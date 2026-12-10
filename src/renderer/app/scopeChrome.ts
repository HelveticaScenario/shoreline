import type { ScopeActiveMode } from '@modular/core';
import './scopeChrome.css';
import type { ScopeConfigPatch } from '@shoreline/lang';
import type { ScopeTimebase } from '../../shared/dsl/scopeConstants';
import {
    type ScopeControlHandlers,
    makeButton,
    setData,
    setText,
} from './scopeChromeDom';
import type { ScopeGroupBar } from './scopeGroupBar';
import { ScopeScaleControls } from './scopeScaleControls';
import { ScopeSignalStabilizer } from './scopeSignalStabilizer';
import { ScopeSingleControls } from './scopeSingleControls';
import { ScopeTriggerHandle } from './scopeTriggerHandle';
import { ScopeVoltageTicks } from './scopeVoltageTicks';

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

export interface ScopeChromeOptions {
    heightPx: number;
    flex: boolean;
    initialTimebase?: ScopeTimebase;
    initialRange?: [number, number];
    rangeExplicit?: boolean;
    sideLabel?: 'L' | 'R';
    groupBar?: ScopeGroupBar | null;
    onWriteConfig?: (patch: ScopeConfigPatch) => void;
}

/**
 * HTML chrome flanking an oscilloscope's waveform `<canvas>`:
 * crisp left voltage ticks (`5.0v / 0v / -5.0v`) and right diagnostic readout
 * (`ROLL`/`TRIG` button, stabilized pitch/chord/`Freq unknown` line,
 * voltage stats, and single-pane timebase/range/auto controls).
 */
export class ScopeChrome {
    readonly root: HTMLDivElement;
    readonly canvas: HTMLCanvasElement;
    readonly groupBar: ScopeGroupBar | null;
    readonly onWriteConfig: ((patch: ScopeConfigPatch) => void) | null;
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
    private heightPx: number;
    private lastRange: [number, number];
    private readonly signalStabilizer = new ScopeSignalStabilizer();
    private handlers: ScopeControlHandlers | null = null;

    /** Called synchronously right after this canvas's backing store resizes to prevent blank-frame flicker. */
    onResize: (() => void) | null = null;

    constructor({
        heightPx,
        flex,
        initialTimebase,
        initialRange = [-5, 5],
        rangeExplicit = false,
        sideLabel,
        groupBar = null,
        onWriteConfig,
    }: ScopeChromeOptions) {
        this.heightPx = heightPx;
        this.groupBar = groupBar;
        this.onWriteConfig = onWriteConfig ?? null;
        this.lastRange = [initialRange[0], initialRange[1]];
        const showControls = !groupBar;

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
            onCancel: () => this.handlers?.onCancelTriggerThreshold(),
            onCommit: (volts) => this.handlers?.onCommitTriggerThreshold(volts),
            onDrag: (volts) => this.handlers?.onDragTriggerThreshold(volts),
            plotArea: this.plotArea,
            range: () => this.lastRange,
        });

        this.plotArea.appendChild(this.canvas);
        this.plotArea.appendChild(this.triggerHandle.root);

        // Right HTML diagnostic readout + controls
        const rightGutter = document.createElement('div');
        rightGutter.className = 'scope-gutter-right';

        const headerRow = document.createElement('div');
        headerRow.className = 'scope-header-row';

        this.modeBadge = makeButton({
            className: 'scope-mode-badge',
            onClick: () => this.handlers?.onToggleTriggerMode(),
        });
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

        const makeStatRow = (labelText: string) => {
            const row = document.createElement('div');
            row.className = 'scope-stat-line';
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
        const minStat = makeStatRow('min');
        const maxStat = makeStatRow('max');
        const ppStat = makeStatRow('p-p');
        this.minVal = minStat.val;
        this.maxVal = maxStat.val;
        this.ppVal = ppStat.val;
        statsGrid.appendChild(minStat.row);
        statsGrid.appendChild(maxStat.row);
        statsGrid.appendChild(ppStat.row);

        rightGutter.appendChild(headerRow);
        rightGutter.appendChild(this.signalLine);
        rightGutter.appendChild(statsGrid);

        if (showControls) {
            const headerActions = document.createElement('div');
            headerActions.className = 'scope-header-actions';
            this.singleControls = new ScopeSingleControls({
                onRearmSingle: () => this.handlers?.onRearmSingle(),
                onToggleSingleMode: () => this.handlers?.onToggleSingleMode(),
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
                    onAutoScale: () => this.handlers?.onAutoScale(),
                    onSelectRange: (range) =>
                        this.handlers?.onSelectRange(range),
                    onSelectTimebase: (tb) =>
                        this.handlers?.onSelectTimebase(tb),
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

    bind(handlers: ScopeControlHandlers): void {
        this.handlers = handlers;
    }

    /** Clean up any active window listeners (e.g. if disposed mid-drag). */
    dispose(): void {
        this.triggerHandle.dispose();
    }

    /** True while the user is actively dragging the trigger threshold handle. */
    isDraggingTrigger(): boolean {
        return this.triggerHandle.isDragging();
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

    setTimebase(timebase: ScopeTimebase): void {
        this.scaleControls?.setTimebase(timebase);
    }

    private applyRangeTicks(range: [number, number]): void {
        if (this.lastRange[0] === range[0] && this.lastRange[1] === range[1]) {
            return;
        }
        this.lastRange = [range[0], range[1]];
        this.ticks.setRange(range, this.heightPx);
    }

    private syncRange(range: [number, number]): void {
        this.applyRangeTicks(range);
        this.updateTriggerHandle();
    }

    setRange(range: [number, number]): void {
        this.scaleControls?.setRange(range);
        this.syncRange(range);
    }

    /** Show the scale a run configured, as a freshly built chrome would. */
    resetScale(
        timebase: ScopeTimebase | undefined,
        range: [number, number],
        rangeExplicit: boolean,
    ): void {
        this.scaleControls?.reset(timebase, range, rangeExplicit);
        this.syncRange(range);
    }

    syncRangeFromDefault(range: [number, number]): void {
        this.scaleControls?.syncRangeFromDefault(range);
        this.syncRange(range);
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
        this.applyRangeTicks(readout.range);

        const justFrozeSingle =
            this.activeMode !== 'single' && readout.activeMode === 'single';
        this.activeMode = readout.activeMode;
        this.refreshModeLabel();
        if (!this.triggerHandle.isDragging()) {
            this.triggerHandle.level = readout.triggerLevel;
        }
        this.updateTriggerHandle();
        this.scaleControls?.syncTimebaseFromStats(
            readout.msPerFrame,
            readout.timebaseLabel,
        );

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

export function scopeChromeOf(
    canvas: HTMLCanvasElement,
): ScopeChrome | undefined {
    return CHROME_BY_CANVAS.get(canvas);
}
