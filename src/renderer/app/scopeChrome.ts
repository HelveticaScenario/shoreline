import type { ScopeActiveMode } from '@modular/core';
import './scopeChrome.css';
import type { ScopeConfigPatch, ScopeTimebaseLiteral } from '@shoreline/lang';
import { setData, setText, suppressBtn } from './scopeChromeDom';
import { ScopeScaleControls } from './scopeScaleControls';
import { ScopeSignalStabilizer } from './scopeSignalStabilizer';
import { ScopeSingleControls } from './scopeSingleControls';
import { ScopeTriggerHandle } from './scopeTriggerHandle';
import { ScopeVoltageTicks } from './scopeVoltageTicks';

export {
    type ScopeTriggerOption,
    createScopeGroupBar,
    linkScopeGroupBar,
} from './scopeGroupBar';

export type ScopeTriggerRole = 'self' | 'source' | 'follower';

export interface ScopeChromeReadout {
    range: [number, number];
    activeMode: ScopeActiveMode;
    msPerFrame: number;
    timebaseLabel: string | null;
    triggerLevel: number | null;
    detectedHz: number | null;
    chordName: string | null;
    min: number;
    max: number;
    peakToPeak: number;
}

const MIN_WIDTH_FOR_STATS = 280;
const MIN_WIDTH_FOR_STATS_COMPACT = 210;
const MIN_WIDTH_FOR_LEGEND = 140;

/**
 * HTML chrome flanking an oscilloscope's waveform `<canvas>`:
 * crisp left voltage ticks (`5.0v / 0v / -5.0v`) and right diagnostic readout
 * (`ROLL`/`TRIG` button, stabilized pitch/chord/`Freq unknown` line,
 * voltage stats, and single-pane timebase/range/auto controls).
 */
export class ScopeChrome {
    readonly root: HTMLDivElement;
    readonly canvas: HTMLCanvasElement;
    private readonly plotArea: HTMLDivElement;
    private readonly triggerHandle: ScopeTriggerHandle;
    private readonly ticks: ScopeVoltageTicks;
    private readonly modeBadge: HTMLButtonElement;
    private readonly modeLabel: HTMLSpanElement;
    private readonly scaleControls: ScopeScaleControls | null;
    private readonly singleControls: ScopeSingleControls | null;
    private readonly signalLine: HTMLDivElement;
    private readonly minVal: HTMLSpanElement;
    private readonly maxVal: HTMLSpanElement;
    private readonly ppVal: HTMLSpanElement;
    private triggerRole: ScopeTriggerRole = 'self';
    private activeMode: ScopeActiveMode = 'roll';
    private layoutMeasured = false;
    private readonly showControls: boolean;
    private heightPx: number;
    private lastRange: [number, number] = [-5, 5];
    private readonly signalStabilizer = new ScopeSignalStabilizer();

    onToggleTriggerMode: (() => void) | null = null;
    onToggleSingleMode: (() => void) | null = null;
    onRearmSingle: (() => void) | null = null;
    onDragTriggerThreshold: ((volts: number) => void) | null = null;
    onCommitTriggerThreshold: ((volts: number) => void) | null = null;
    onCancelTriggerThreshold: (() => void) | null = null;
    onAutoScale: (() => void) | null = null;
    onSelectTimebase: ((timebase: ScopeTimebaseLiteral) => void) | null = null;
    onSelectRange: ((range: [number, number]) => void) | null = null;
    onWriteConfig: ((patch: ScopeConfigPatch) => void) | null = null;
    /** Called synchronously right after this canvas's backing store resizes to prevent blank-frame flicker. */
    onResize: (() => void) | null = null;

    constructor(
        heightPx: number,
        flex: boolean,
        initialTimebase?: ScopeTimebaseLiteral,
        initialRange: [number, number] = [-5, 5],
        rangeExplicit = false,
        sideLabel?: 'L' | 'R',
        showControls = true,
    ) {
        this.heightPx = heightPx;
        this.showControls = showControls;
        this.lastRange = [initialRange[0], initialRange[1]];

        this.root = document.createElement('div');
        this.root.className = 'scope-canvas-wrap';
        this.root.style.height = `${heightPx}px`;
        if (!showControls) {
            setData(this.root, 'sharedControls', 'true');
        }
        if (flex) {
            this.root.style.flex = '1 1 0';
            this.root.style.minWidth = '0';
        } else {
            this.root.style.width = '100%';
        }

        this.ticks = new ScopeVoltageTicks(initialRange, heightPx);

        // Center waveform canvas + draggable trigger threshold overlay
        this.plotArea = document.createElement('div');
        this.plotArea.className = 'scope-plot-area';

        this.canvas = document.createElement('canvas');
        this.canvas.className = 'scope-canvas';
        this.canvas.style.height = `${heightPx}px`;

        this.triggerHandle = new ScopeTriggerHandle({
            heightPx: () => this.heightPx,
            onCancel: () => this.onCancelTriggerThreshold?.(),
            onCommit: (volts) => this.onCommitTriggerThreshold?.(volts),
            onDrag: (volts) => this.onDragTriggerThreshold?.(volts),
            plotArea: this.plotArea,
            range: () => this.lastRange,
            refresh: () => this.updateTriggerHandle(),
        });

        this.plotArea.appendChild(this.canvas);
        this.plotArea.appendChild(this.triggerHandle.root);

        // Right HTML diagnostic readout + controls
        const rightGutter = document.createElement('div');
        rightGutter.className = 'scope-gutter-right';

        const headerRow = document.createElement('div');
        headerRow.className = 'scope-header-row';

        this.modeBadge = document.createElement('button');
        this.modeBadge.type = 'button';
        this.modeBadge.className = 'scope-mode-badge';
        setData(this.modeBadge, 'mode', 'roll');
        const dot = document.createElement('span');
        dot.className = 'scope-mode-dot';
        this.modeLabel = document.createElement('span');
        this.modeLabel.className = 'scope-mode-label';
        this.modeLabel.textContent = 'ROLL';
        this.modeBadge.appendChild(dot);
        this.modeBadge.appendChild(this.modeLabel);

        headerRow.appendChild(this.modeBadge);

        this.signalLine = document.createElement('div');
        this.signalLine.className = 'scope-signal-line';
        this.signalLine.textContent = 'Freq unknown';
        setData(this.signalLine, 'state', 'unknown');

        const makeStatRow = (labelText: string, cls: string) => {
            const row = document.createElement('div');
            row.className = `scope-stat-line ${cls}`;
            const lbl = document.createElement('span');
            lbl.className = 'scope-stat-label';
            lbl.textContent = labelText;
            const val = document.createElement('span');
            val.className = 'scope-stat-val';
            row.appendChild(lbl);
            row.appendChild(val);
            return { row, val };
        };

        const statsGrid = document.createElement('div');
        statsGrid.className = 'scope-stats-grid';
        const minStat = makeStatRow('min', 'scope-stat-min');
        const maxStat = makeStatRow('max', 'scope-stat-max');
        const ppStat = makeStatRow('p-p', 'scope-stat-pp');
        this.minVal = minStat.val;
        this.maxVal = maxStat.val;
        this.ppVal = ppStat.val;
        statsGrid.appendChild(minStat.row);
        statsGrid.appendChild(maxStat.row);
        statsGrid.appendChild(ppStat.row);

        rightGutter.appendChild(headerRow);
        rightGutter.appendChild(this.signalLine);
        rightGutter.appendChild(statsGrid);

        this.modeBadge.addEventListener?.('mousedown', suppressBtn);
        this.modeBadge.addEventListener?.('click', (e) => {
            e.stopPropagation();
            this.onToggleTriggerMode?.();
        });

        if (showControls) {
            const headerActions = document.createElement('div');
            headerActions.className = 'scope-header-actions';
            this.singleControls = new ScopeSingleControls({
                onRearmSingle: () => this.onRearmSingle?.(),
                onToggleSingleMode: () => this.onToggleSingleMode?.(),
            });
            headerActions.appendChild(this.singleControls.rearmBtn);
            headerActions.appendChild(this.singleControls.singleBtn);
            headerRow.appendChild(headerActions);

            const scaleGrid = document.createElement('div');
            scaleGrid.className = 'scope-scale-grid';
            this.scaleControls = new ScopeScaleControls(
                initialTimebase,
                initialRange,
                rangeExplicit,
                {
                    onAutoScale: () => this.onAutoScale?.(),
                    onSelectRange: (range) => this.onSelectRange?.(range),
                    onSelectTimebase: (tb) => this.onSelectTimebase?.(tb),
                },
            );
            scaleGrid.appendChild(this.scaleControls.timebaseSelect);
            scaleGrid.appendChild(this.scaleControls.rangeSelect);
            scaleGrid.appendChild(this.scaleControls.polarityBtn);
            scaleGrid.appendChild(this.scaleControls.autoBtn);
            rightGutter.appendChild(scaleGrid);
        } else {
            this.singleControls = null;
            this.scaleControls = null;
        }
        this.refreshModeLabel();

        if (sideLabel) {
            setData(this.root, 'hasSide', 'true');
            const sideBadge = document.createElement('div');
            sideBadge.className = 'scope-side-badge';
            setData(sideBadge, 'side', sideLabel);
            sideBadge.textContent = sideLabel;
            this.root.appendChild(sideBadge);
        }
        this.root.appendChild(this.ticks.root);
        this.root.appendChild(this.plotArea);
        this.root.appendChild(rightGutter);

        CHROME_BY_CANVAS.set(this.canvas, this);
    }

    /** Clean up any active window listeners (e.g. if disposed mid-drag). */
    dispose(): void {
        this.triggerHandle.dispose();
    }

    /** True while the user is actively dragging the trigger threshold handle. */
    isDraggingTrigger(): boolean {
        return this.triggerHandle.isDragging();
    }

    /** Sync narrow-pane gutter hiding against the current displayed width. */
    updateNarrowLayout(): void {
        const totalWidth = this.root.clientWidth;
        if (totalWidth <= 0) {
            return;
        }
        this.layoutMeasured = true;
        const statsThreshold = this.showControls
            ? MIN_WIDTH_FOR_STATS
            : MIN_WIDTH_FOR_STATS_COMPACT;
        const narrow =
            totalWidth < MIN_WIDTH_FOR_LEGEND
                ? 'both'
                : totalWidth < statsThreshold
                  ? 'stats'
                  : 'none';
        setData(this.root, 'narrow', narrow);
    }

    setHeight(heightPx: number): void {
        this.heightPx = heightPx;
        this.root.style.height = `${heightPx}px`;
        this.canvas.style.height = `${heightPx}px`;
        this.ticks.updateZeroTick(
            this.lastRange[0],
            this.lastRange[1],
            heightPx,
        );
        this.updateTriggerHandle();
    }

    private updateTriggerHandle(): void {
        this.triggerHandle.render(
            this.activeMode !== 'roll' && this.triggerRole !== 'follower',
        );
    }

    setTimebase(timebase: ScopeTimebaseLiteral): void {
        this.scaleControls?.setTimebase(timebase);
    }

    syncTimebaseFromStats(
        msPerFrame: number,
        timebaseLabel: string | null,
    ): void {
        this.scaleControls?.syncTimebaseFromStats(msPerFrame, timebaseLabel);
    }

    private applyRangeTicks(range: [number, number]): void {
        this.lastRange = [range[0], range[1]];
        this.ticks.setRange(range, this.heightPx);
    }

    setRange(range: [number, number]): void {
        this.scaleControls?.setRange(range);
        this.applyRangeTicks(range);
        this.updateTriggerHandle();
    }

    /** Show the scale a run configured, as a freshly built chrome would. */
    resetScale(
        timebase: ScopeTimebaseLiteral | undefined,
        range: [number, number],
        rangeExplicit: boolean,
    ): void {
        this.scaleControls?.reset(timebase, range, rangeExplicit);
        this.applyRangeTicks(range);
        this.updateTriggerHandle();
    }

    syncRangeFromDefault(range: [number, number]): void {
        this.scaleControls?.syncRangeFromDefault(range);
        this.applyRangeTicks(range);
        this.updateTriggerHandle();
    }

    setTriggerRole(role: ScopeTriggerRole): void {
        this.triggerRole = role;
        setData(this.modeBadge, 'triggerRole', role);
        this.refreshModeLabel();
        this.updateTriggerHandle();
    }

    setActiveMode(mode: ScopeActiveMode): void {
        this.activeMode = mode;
        this.refreshModeLabel();
        this.updateTriggerHandle();
    }

    private refreshModeLabel(): void {
        const modeText =
            this.activeMode === 'single'
                ? 'HELD'
                : this.activeMode === 'arm' || this.activeMode === 'wait'
                  ? 'WAIT'
                  : this.activeMode === 'trig'
                    ? this.triggerRole === 'source'
                        ? 'SRC'
                        : this.triggerRole === 'follower'
                          ? 'SYNC'
                          : 'TRIG'
                    : 'ROLL';
        setData(this.modeBadge, 'mode', this.activeMode);
        setText(this.modeLabel, modeText);
        this.modeBadge.title =
            this.activeMode === 'roll'
                ? 'Rolling mode — click to switch to Triggered (TRIG)'
                : 'Triggered mode — click to switch to Rolling (ROLL)';

        this.singleControls?.setActiveMode(this.activeMode);
    }

    /** Update HTML gutters from the latest engine frame, touching DOM only on change. */
    update(readout: ScopeChromeReadout): void {
        if (!this.layoutMeasured) {
            this.updateNarrowLayout();
        }

        this.applyRangeTicks(readout.range);

        const justFrozeSingle =
            this.activeMode !== 'single' && readout.activeMode === 'single';
        this.activeMode = readout.activeMode;
        this.refreshModeLabel();
        if (!this.triggerHandle.isDragging()) {
            this.triggerHandle.level = readout.triggerLevel;
        }
        this.updateTriggerHandle();
        this.syncTimebaseFromStats(readout.msPerFrame, readout.timebaseLabel);

        const stableSignal = this.signalStabilizer.update(
            {
                chordName: readout.chordName,
                detectedHz: readout.detectedHz,
                immediate: justFrozeSingle,
            },
            performance.now(),
        );
        setText(this.signalLine, stableSignal.text);
        setData(this.signalLine, 'state', stableSignal.state);
        this.signalLine.title = stableSignal.title;

        setText(this.minVal, `${readout.min.toFixed(2)}v`);
        setText(this.maxVal, `${readout.max.toFixed(2)}v`);
        setText(this.ppVal, `${readout.peakToPeak.toFixed(2)}v`);
    }
}

const CHROME_BY_CANVAS = new WeakMap<HTMLCanvasElement, ScopeChrome>();

export function createScopeChrome(
    heightPx: number,
    flex: boolean,
    initialTimebase?: ScopeTimebaseLiteral,
    initialRange: [number, number] = [-5, 5],
    rangeExplicit = false,
    sideLabel?: 'L' | 'R',
    showControls = true,
): ScopeChrome {
    return new ScopeChrome(
        heightPx,
        flex,
        initialTimebase,
        initialRange,
        rangeExplicit,
        sideLabel,
        showControls,
    );
}

export function scopeChromeOf(
    canvas: HTMLCanvasElement,
): ScopeChrome | undefined {
    return CHROME_BY_CANVAS.get(canvas);
}
