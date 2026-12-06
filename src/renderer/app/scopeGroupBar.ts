import type { ScopeActiveMode } from '@modular/core';
import { SCOPE_GROUP_BAR_HEIGHT } from '../../shared/dsl/scopeConstants';
import type { ScopeConfigPatch, ScopeTimebaseLiteral } from '@shoreline/lang';
import { setData, setText, stopOnly } from './scopeChromeDom';
import { ScopeScaleControls } from './scopeScaleControls';
import { ScopeChordStabilizer } from './scopeSignalStabilizer';
import { ScopeSingleControls } from './scopeSingleControls';

export interface ScopeTriggerOption {
    laneKey: string;
    label: string;
    spec: string;
}

/**
 * Slim header toolbar rendered once above a split `.scope()` zone:
 * left chord badge and right-aligned controls for `Timebase`, `Range`,
 * `Auto`, `Trigger` source, and `Single` capture.
 */
export class ScopeGroupBar {
    readonly root: HTMLDivElement;
    private readonly chordBadge: HTMLSpanElement;
    private readonly scaleControls: ScopeScaleControls;
    private readonly singleControls: ScopeSingleControls | null;
    private readonly triggerSelect: HTMLSelectElement | null;
    private readonly triggerOptions: ScopeTriggerOption[];
    private readonly chordStabilizer = new ScopeChordStabilizer();

    onAutoScale: (() => void) | null = null;
    onSelectTimebase: ((timebase: ScopeTimebaseLiteral) => void) | null = null;
    onSelectRange: ((range: [number, number]) => void) | null = null;
    onToggleSingleMode: (() => void) | null = null;
    onRearmSingle: (() => void) | null = null;
    onSelectTriggerSource:
        ((laneKey: string | null, spec: string | null) => void) | null = null;
    onWriteConfig: ((patch: ScopeConfigPatch) => void) | null = null;

    constructor(
        triggerOptions: ScopeTriggerOption[],
        initialTimebase?: ScopeTimebaseLiteral,
        initialRange: [number, number] = [-5, 5],
        rangeExplicit = false,
        initialTriggerSourceKey?: string | null,
    ) {
        this.triggerOptions = triggerOptions;

        this.root = document.createElement('div');
        this.root.className = 'scope-group-bar';
        this.root.style.height = `${SCOPE_GROUP_BAR_HEIGHT}px`;

        this.chordBadge = document.createElement('span');
        this.chordBadge.className = 'scope-group-bar-chord';
        setData(this.chordBadge, 'empty', 'true');
        this.root.appendChild(this.chordBadge);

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

        // Timebase & Range controls + shared Auto button
        const tbGroup = document.createElement('div');
        tbGroup.className = 'scope-group-bar-group';
        const tbLabel = document.createElement('span');
        tbLabel.className = 'scope-group-bar-label';
        tbLabel.textContent = 'Timebase';
        tbGroup.appendChild(tbLabel);
        tbGroup.appendChild(this.scaleControls.timebaseSelect);
        this.root.appendChild(tbGroup);

        const rangeGroup = document.createElement('div');
        rangeGroup.className = 'scope-group-bar-group';
        const rangeLabel = document.createElement('span');
        rangeLabel.className = 'scope-group-bar-label';
        rangeLabel.textContent = 'Range';
        rangeGroup.appendChild(rangeLabel);
        rangeGroup.appendChild(this.scaleControls.rangeSelect);
        rangeGroup.appendChild(this.scaleControls.polarityBtn);
        rangeGroup.appendChild(this.scaleControls.autoBtn);
        this.root.appendChild(rangeGroup);

        // Trigger source & single-shot group
        if (triggerOptions.length > 0) {
            const sep = document.createElement('span');
            sep.className = 'scope-group-bar-sep';
            this.root.appendChild(sep);

            const trigGroup = document.createElement('div');
            trigGroup.className = 'scope-group-bar-group';

            const trigLabel = document.createElement('span');
            trigLabel.className = 'scope-group-bar-label';
            trigLabel.textContent = 'Trigger';

            const trigSelect = document.createElement('select');
            trigSelect.className = 'scope-overlay-btn scope-overlay-trigger';
            trigSelect.title =
                'Align all panes to one trigger source, or trigger each lane independently';
            const perLaneOpt = document.createElement('option');
            perLaneOpt.value = '';
            perLaneOpt.textContent = 'Per lane';
            trigSelect.appendChild(perLaneOpt);
            for (const opt of triggerOptions) {
                const el = document.createElement('option');
                el.value = opt.laneKey;
                el.textContent = opt.label;
                trigSelect.appendChild(el);
            }
            this.triggerSelect = trigSelect;
            this.setTriggerSource(initialTriggerSourceKey ?? null);

            trigSelect.addEventListener?.('mousedown', stopOnly);
            trigSelect.addEventListener?.('click', stopOnly);
            trigSelect.addEventListener?.('change', () => {
                const val = trigSelect.value;
                if (!val) {
                    this.setTriggerSource(null);
                    this.onSelectTriggerSource?.(null, null);
                    return;
                }
                const matched = this.triggerOptions.find(
                    (o) => o.laneKey === val,
                );
                this.setTriggerSource(val);
                this.onSelectTriggerSource?.(val, matched?.spec ?? null);
            });

            this.singleControls = new ScopeSingleControls({
                onRearmSingle: () => this.onRearmSingle?.(),
                onToggleSingleMode: () => this.onToggleSingleMode?.(),
            });

            trigGroup.appendChild(trigLabel);
            trigGroup.appendChild(trigSelect);
            trigGroup.appendChild(this.singleControls.singleBtn);
            trigGroup.appendChild(this.singleControls.rearmBtn);
            this.root.appendChild(trigGroup);
        } else {
            this.triggerSelect = null;
            this.singleControls = null;
        }
    }

    setTimebase(timebase: ScopeTimebaseLiteral): void {
        this.scaleControls.setTimebase(timebase);
    }

    syncTimebaseFromStats(
        msPerFrame: number,
        timebaseLabel: string | null,
    ): void {
        this.scaleControls.syncTimebaseFromStats(msPerFrame, timebaseLabel);
    }

    setRange(range: [number, number]): void {
        this.scaleControls.setRange(range);
    }

    syncRangeFromDefault(range: [number, number]): void {
        this.scaleControls.syncRangeFromDefault(range);
    }

    /** Show the scale a run configured, as a freshly built bar would. */
    resetScale(
        timebase: ScopeTimebaseLiteral | undefined,
        range: [number, number],
        rangeExplicit: boolean,
    ): void {
        this.scaleControls.reset(timebase, range, rangeExplicit);
    }

    setTriggerSource(laneKey: string | null): void {
        if (!this.triggerSelect) {
            return;
        }
        const val = laneKey ?? '';
        this.triggerSelect.value = val;
        setData(this.triggerSelect, 'active', val ? 'true' : 'false');
    }

    setActiveMode(mode: ScopeActiveMode): void {
        this.singleControls?.setActiveMode(mode);
    }

    setChordName(chordName: string | null, immediate = false): void {
        const stable = this.chordStabilizer.update(
            chordName,
            performance.now(),
            immediate,
        );
        setText(this.chordBadge, stable ?? '');
        setData(this.chordBadge, 'empty', stable ? 'false' : 'true');
        this.chordBadge.title = stable
            ? `Detected chord across lanes: ${stable}`
            : '';
    }
}

const GROUP_BAR_BY_CANVAS = new WeakMap<HTMLCanvasElement, ScopeGroupBar>();

export function createScopeGroupBar(
    triggerOptions: ScopeTriggerOption[],
    initialTimebase?: ScopeTimebaseLiteral,
    initialRange: [number, number] = [-5, 5],
    rangeExplicit = false,
    initialTriggerSourceKey?: string | null,
): ScopeGroupBar {
    return new ScopeGroupBar(
        triggerOptions,
        initialTimebase,
        initialRange,
        rangeExplicit,
        initialTriggerSourceKey,
    );
}

export function linkScopeGroupBar(
    canvas: HTMLCanvasElement,
    bar: ScopeGroupBar,
): void {
    GROUP_BAR_BY_CANVAS.set(canvas, bar);
}

export function scopeGroupBarOf(
    canvas: HTMLCanvasElement,
): ScopeGroupBar | undefined {
    return GROUP_BAR_BY_CANVAS.get(canvas);
}
