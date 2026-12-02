import type { ScopeActiveMode } from '@modular/core';
import './scopeChrome.css';
import { SCOPE_GROUP_BAR_HEIGHT } from '../../shared/dsl/scopeConstants';
import type { ScopeTriggerEditValue } from '../dsl/scopeSourceEdit';
import { SCOPE_PLOT_PAD_Y_CSS } from './oscilloscope';
import { SCOPE_RANGE_STEPS, formatVoltageTick } from './scopeAutoRange';
import {
    ScopeChordStabilizer,
    ScopeSignalStabilizer,
} from './scopeSignalStabilizer';

export { SCOPE_GROUP_BAR_HEIGHT };

export type ScopeTimebaseChoice =
    { kind: 'ms'; ms: number } | { kind: 'division'; division: 'beat' | 'bar' };

export type ScopeTimebaseLiteral = number | 'beat' | 'bar';

export type ScopeTriggerRole = 'self' | 'source' | 'follower';

export interface ScopeTriggerOption {
    laneKey: string;
    label: string;
    spec: string;
}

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

const DEFAULT_TIMEBASE_VALUE = 'ms:500';

const TIMEBASE_PRESETS: ReadonlyArray<{
    value: string;
    label: string;
}> = [
    { label: '1 ms', value: 'ms:1' },
    { label: '2 ms', value: 'ms:2' },
    { label: '5 ms', value: 'ms:5' },
    { label: '10 ms', value: 'ms:10' },
    { label: '20 ms', value: 'ms:20' },
    { label: '50 ms', value: 'ms:50' },
    { label: '100 ms', value: 'ms:100' },
    { label: '200 ms', value: 'ms:200' },
    { label: '500 ms', value: 'ms:500' },
    { label: '1 s', value: 'ms:1000' },
    { label: '2 s', value: 'ms:2000' },
    { label: '1 beat', value: 'div:beat' },
    { label: '1 bar', value: 'div:bar' },
];

const RANGE_PRESETS: ReadonlyArray<{
    value: string;
    label: string;
    volts: number;
}> = SCOPE_RANGE_STEPS.map((volts) => ({
    label: `${volts}V`,
    value: `v:${volts}`,
    volts,
}));

function parseTimebaseValue(value: string): ScopeTimebaseChoice {
    if (value === 'div:beat') {
        return { division: 'beat', kind: 'division' };
    }
    if (value === 'div:bar') {
        return { division: 'bar', kind: 'division' };
    }
    if (value.startsWith('ms:')) {
        const ms = Number(value.slice(3));
        if (Number.isFinite(ms) && ms > 0) {
            return { kind: 'ms', ms };
        }
    }
    return { kind: 'ms', ms: 500 };
}

function formatCustomMs(ms: number): string {
    return ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${ms} ms`;
}

function formatCompactVolts(v: number): string {
    const rounded = Math.round(v * 100) / 100;
    return `${rounded}V`;
}

function ensureOption(
    select: HTMLSelectElement,
    value: string,
    label: string,
): void {
    const existing = select.options ? Array.from(select.options) : [];
    if (existing.some((opt) => opt.value === value)) {
        return;
    }
    const custom = document.createElement('option');
    custom.value = value;
    custom.textContent = label;
    select.appendChild(custom);
}

function ensureTimebaseOption(select: HTMLSelectElement, value: string): void {
    if (!value.startsWith('ms:')) {
        return;
    }
    const ms = Number(value.slice(3));
    if (!Number.isFinite(ms) || ms <= 0) {
        return;
    }
    ensureOption(select, value, formatCustomMs(ms));
}

function statsToTimebaseValue(
    msPerFrame: number,
    timebaseLabel: string | null,
): string | null {
    if (timebaseLabel === '1 bar') {
        return 'div:bar';
    }
    if (timebaseLabel === '1 beat') {
        return 'div:beat';
    }
    if (Number.isFinite(msPerFrame) && msPerFrame > 0) {
        return `ms:${Math.max(1, Math.round(msPerFrame))}`;
    }
    return null;
}

interface DecomposedRange {
    bipolar: boolean;
    magnitude: number;
    value: string;
    label: string;
}

function decomposeRange(range: [number, number]): DecomposedRange {
    const [lo, hi] = range;
    if (Math.abs(lo) < 1e-6 && hi > 0) {
        const mag = Math.round(hi * 100) / 100;
        return {
            bipolar: false,
            label: formatCompactVolts(mag),
            magnitude: mag,
            value: `v:${mag}`,
        };
    }
    if (lo < 0 && Math.abs(lo + hi) < 1e-6) {
        const mag = Math.round(hi * 100) / 100;
        return {
            bipolar: true,
            label: formatCompactVolts(mag),
            magnitude: mag,
            value: `v:${mag}`,
        };
    }
    const mag = Math.max(Math.abs(lo), Math.abs(hi), 0.25);
    const loR = Math.round(lo * 100) / 100;
    const hiR = Math.round(hi * 100) / 100;
    return {
        bipolar: lo < 0,
        label: `${loR}..${hiR}V`,
        magnitude: Math.round(mag * 100) / 100,
        value: `custom:${loR},${hiR}`,
    };
}

function parseRangeSelectValue(
    value: string,
    bipolar: boolean,
): [number, number] | null {
    if (value.startsWith('v:')) {
        const mag = Number(value.slice(2));
        if (Number.isFinite(mag) && mag > 0) {
            return bipolar ? [-mag, mag] : [0, mag];
        }
    }
    if (value.startsWith('custom:')) {
        const parts = value.slice(7).split(',').map(Number);
        if (
            parts.length === 2 &&
            Number.isFinite(parts[0]) &&
            Number.isFinite(parts[1]) &&
            parts[1] > parts[0]
        ) {
            return [parts[0], parts[1]];
        }
    }
    return null;
}

function setText(el: HTMLElement, text: string): void {
    if (el.textContent !== text) {
        el.textContent = text;
    }
}

function setData(el: HTMLElement, key: string, value: string): void {
    if (el.dataset[key] !== value) {
        el.dataset[key] = value;
    }
}

function buildTimebaseSelect(initialTimebase?: ScopeTimebaseLiteral): {
    select: HTMLSelectElement;
    initialValue: string;
    hasExplicit: boolean;
} {
    const select = document.createElement('select');
    select.className = 'scope-overlay-btn scope-overlay-timebase';
    select.title = 'Scope timebase';
    for (const preset of TIMEBASE_PRESETS) {
        const opt = document.createElement('option');
        opt.value = preset.value;
        opt.textContent = preset.label;
        select.appendChild(opt);
    }
    let initialValue = DEFAULT_TIMEBASE_VALUE;
    let hasExplicit = false;
    if (initialTimebase === 'beat' || initialTimebase === 'bar') {
        initialValue = `div:${initialTimebase}`;
        hasExplicit = true;
    } else if (
        typeof initialTimebase === 'number' &&
        Number.isFinite(initialTimebase) &&
        initialTimebase > 0
    ) {
        initialValue = `ms:${initialTimebase}`;
        ensureTimebaseOption(select, initialValue);
        hasExplicit = true;
    }
    return { hasExplicit, initialValue, select };
}

function buildRangeSelect(initialRange: [number, number]): {
    select: HTMLSelectElement;
    state: DecomposedRange;
} {
    const select = document.createElement('select');
    select.className = 'scope-overlay-btn scope-overlay-range';
    select.title = 'Scope voltage range';
    for (const preset of RANGE_PRESETS) {
        const opt = document.createElement('option');
        opt.value = preset.value;
        opt.textContent = preset.label;
        select.appendChild(opt);
    }
    const state = decomposeRange(initialRange);
    ensureOption(select, state.value, state.label);
    select.value = state.value;
    return { select, state };
}

function updatePolarityButton(btn: HTMLButtonElement, bipolar: boolean): void {
    setText(btn, bipolar ? '±' : '+');
    setData(btn, 'polarity', bipolar ? 'bipolar' : 'unipolar');
    btn.title = bipolar
        ? 'Bipolar (±V) — click to switch to unipolar (0..+V)'
        : 'Unipolar (0..+V) — click to switch to bipolar (±V)';
}

function choiceToTimebaseLiteral(
    choice: ScopeTimebaseChoice,
): ScopeTimebaseLiteral {
    return choice.kind === 'ms' ? choice.ms : choice.division;
}

/**
 * Slim header toolbar rendered once above a split `.scope()` zone:
 * right-aligned controls for `Timebase`, `Range`, and `Trigger` source.
 */
export class ScopeGroupBar {
    readonly root: HTMLDivElement;
    private readonly chordBadge: HTMLSpanElement;
    private readonly triggerSelect: HTMLSelectElement | null;
    private readonly singleBtn: HTMLButtonElement | null;
    private readonly rearmBtn: HTMLButtonElement | null;
    private readonly triggerOptions: ScopeTriggerOption[];
    private readonly timebaseSelect: HTMLSelectElement;
    private readonly rangeSelect: HTMLSelectElement;
    private readonly polarityBtn: HTMLButtonElement;
    private readonly autoBtn: HTMLButtonElement;
    private timebaseSynced: boolean;
    private rangeSynced: boolean;
    private rangeBipolar: boolean;
    private rangeMagnitude: number;
    private readonly chordStabilizer = new ScopeChordStabilizer();

    onAutoScale: (() => void) | null = null;
    onSelectTimebase:
        ((value: string, choice: ScopeTimebaseChoice) => void) | null = null;
    onWriteTimebase: ((timebase: ScopeTimebaseLiteral | null) => void) | null =
        null;
    onSelectRange: ((range: [number, number]) => void) | null = null;
    onWriteRange: ((range: [number, number] | null) => void) | null = null;
    onWriteAutoScale:
        | ((
              timebase: ScopeTimebaseLiteral | null,
              range: [number, number] | null,
              trigger: ScopeTriggerEditValue | null,
          ) => void)
        | null = null;
    onToggleSingleMode: (() => void) | null = null;
    onRearmSingle: (() => void) | null = null;
    onWriteTrigger: ((value: ScopeTriggerEditValue) => void) | null = null;
    onSelectTriggerSource:
        ((laneKey: string | null, spec: string | null) => void) | null = null;
    onWriteTriggerSource: ((spec: string | null) => void) | null = null;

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

        const suppressBtn = (e: Event) => {
            e.stopPropagation();
            e.preventDefault();
        };
        const stopOnly = (e: Event) => {
            e.stopPropagation();
        };

        const makeSep = () => {
            const sep = document.createElement('span');
            sep.className = 'scope-group-bar-sep';
            return sep;
        };

        this.chordBadge = document.createElement('span');
        this.chordBadge.className = 'scope-group-bar-chord';
        setData(this.chordBadge, 'empty', 'true');
        this.root.appendChild(this.chordBadge);

        // Timebase & Range controls + shared Auto button
        const tbGroup = document.createElement('div');
        tbGroup.className = 'scope-group-bar-group';

        const tbLabel = document.createElement('span');
        tbLabel.className = 'scope-group-bar-label';
        tbLabel.textContent = 'Timebase';

        const tb = buildTimebaseSelect(initialTimebase);
        this.timebaseSelect = tb.select;
        this.timebaseSynced = tb.hasExplicit;
        this.timebaseSelect.value = tb.initialValue;

        tbGroup.appendChild(tbLabel);
        tbGroup.appendChild(this.timebaseSelect);
        this.root.appendChild(tbGroup);

        const rangeGroup = document.createElement('div');
        rangeGroup.className = 'scope-group-bar-group';

        const rangeLabel = document.createElement('span');
        rangeLabel.className = 'scope-group-bar-label';
        rangeLabel.textContent = 'Range';

        const rng = buildRangeSelect(initialRange);
        this.rangeSelect = rng.select;
        this.rangeSynced = rangeExplicit;
        this.rangeBipolar = rng.state.bipolar;
        this.rangeMagnitude = rng.state.magnitude;

        this.polarityBtn = document.createElement('button');
        this.polarityBtn.type = 'button';
        this.polarityBtn.className = 'scope-overlay-btn scope-overlay-polarity';
        updatePolarityButton(this.polarityBtn, this.rangeBipolar);

        this.autoBtn = document.createElement('button');
        this.autoBtn.type = 'button';
        this.autoBtn.className = 'scope-overlay-btn scope-overlay-auto';
        this.autoBtn.textContent = 'Auto';
        this.autoBtn.title =
            'Auto-scale timebase, voltage range, and trigger mode to the current signal';

        rangeGroup.appendChild(rangeLabel);
        rangeGroup.appendChild(this.rangeSelect);
        rangeGroup.appendChild(this.polarityBtn);
        rangeGroup.appendChild(this.autoBtn);
        this.root.appendChild(rangeGroup);

        // Trigger source group
        if (triggerOptions.length > 0) {
            this.root.appendChild(makeSep());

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
                    this.onWriteTriggerSource?.(null);
                    return;
                }
                const matched = this.triggerOptions.find(
                    (o) => o.laneKey === val,
                );
                this.setTriggerSource(val);
                this.onSelectTriggerSource?.(val, matched?.spec ?? null);
                this.onWriteTriggerSource?.(matched?.spec ?? null);
            });

            const singleBtn = document.createElement('button');
            singleBtn.type = 'button';
            singleBtn.className = 'scope-overlay-btn scope-overlay-single';
            singleBtn.textContent = 'Single';
            singleBtn.style.display = 'none';
            setData(singleBtn, 'active', 'false');
            singleBtn.title =
                'Single-shot trigger (capture one frame and hold)';
            singleBtn.addEventListener?.('mousedown', suppressBtn);
            singleBtn.addEventListener?.('click', (e) => {
                e.stopPropagation();
                this.onToggleSingleMode?.();
            });
            this.singleBtn = singleBtn;

            const rearmBtn = document.createElement('button');
            rearmBtn.type = 'button';
            rearmBtn.className = 'scope-overlay-btn scope-overlay-rearm';
            rearmBtn.textContent = '↻';
            rearmBtn.style.display = 'none';
            rearmBtn.title = 'Re-arm single-shot capture';
            rearmBtn.addEventListener?.('mousedown', suppressBtn);
            rearmBtn.addEventListener?.('click', (e) => {
                e.stopPropagation();
                this.onRearmSingle?.();
            });
            this.rearmBtn = rearmBtn;

            trigGroup.appendChild(trigLabel);
            trigGroup.appendChild(trigSelect);
            trigGroup.appendChild(singleBtn);
            trigGroup.appendChild(rearmBtn);
            this.root.appendChild(trigGroup);
        } else {
            this.triggerSelect = null;
            this.singleBtn = null;
            this.rearmBtn = null;
        }

        // Timebase & Range handlers
        this.timebaseSelect.addEventListener?.('mousedown', stopOnly);
        this.timebaseSelect.addEventListener?.('click', stopOnly);
        this.timebaseSelect.addEventListener?.('change', () => {
            const next = this.timebaseSelect.value;
            this.setTimebaseValue(next);
            const choice = parseTimebaseValue(next);
            this.onSelectTimebase?.(next, choice);
            this.onWriteTimebase?.(choiceToTimebaseLiteral(choice));
        });

        this.rangeSelect.addEventListener?.('mousedown', stopOnly);
        this.rangeSelect.addEventListener?.('click', stopOnly);
        this.rangeSelect.addEventListener?.('change', () => {
            const nextRange = parseRangeSelectValue(
                this.rangeSelect.value,
                this.rangeBipolar,
            );
            if (!nextRange) {
                return;
            }
            this.setRange(nextRange);
            this.onSelectRange?.(nextRange);
            this.onWriteRange?.(nextRange);
        });

        this.polarityBtn.addEventListener?.('mousedown', suppressBtn);
        this.polarityBtn.addEventListener?.('click', (e) => {
            e.stopPropagation();
            const nextBipolar = !this.rangeBipolar;
            const nextRange: [number, number] = nextBipolar
                ? [-this.rangeMagnitude, this.rangeMagnitude]
                : [0, this.rangeMagnitude];
            this.setRange(nextRange);
            this.onSelectRange?.(nextRange);
            this.onWriteRange?.(nextRange);
        });

        this.autoBtn.addEventListener?.('mousedown', suppressBtn);
        this.autoBtn.addEventListener?.('click', (e) => {
            e.stopPropagation();
            this.onAutoScale?.();
        });
    }

    setTimebaseValue(value: string): void {
        this.timebaseSynced = true;
        ensureTimebaseOption(this.timebaseSelect, value);
        this.timebaseSelect.value = value;
    }

    syncTimebaseFromStats(
        msPerFrame: number,
        timebaseLabel: string | null,
    ): void {
        if (this.timebaseSynced) {
            return;
        }
        const value = statsToTimebaseValue(msPerFrame, timebaseLabel);
        if (!value) {
            return;
        }
        this.timebaseSynced = true;
        ensureTimebaseOption(this.timebaseSelect, value);
        this.timebaseSelect.value = value;
    }

    setRange(range: [number, number]): void {
        this.rangeSynced = true;
        const state = decomposeRange(range);
        this.rangeBipolar = state.bipolar;
        this.rangeMagnitude = state.magnitude;
        ensureOption(this.rangeSelect, state.value, state.label);
        this.rangeSelect.value = state.value;
        updatePolarityButton(this.polarityBtn, state.bipolar);
    }

    syncRangeFromDefault(range: [number, number]): void {
        if (this.rangeSynced) {
            return;
        }
        this.setRange(range);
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
        const inTrig = mode !== 'roll';
        const isSingle = mode === 'arm' || mode === 'single';
        if (this.singleBtn) {
            const display = inTrig ? '' : 'none';
            if (this.singleBtn.style.display !== display) {
                this.singleBtn.style.display = display;
            }
            setData(this.singleBtn, 'active', isSingle ? 'true' : 'false');
            this.singleBtn.title = isSingle
                ? 'Single-shot active — click for continuous TRIG'
                : 'Single-shot trigger (capture one frame and hold)';
        }
        if (this.rearmBtn) {
            const rearmDisplay = mode === 'single' ? '' : 'none';
            if (this.rearmBtn.style.display !== rearmDisplay) {
                this.rearmBtn.style.display = rearmDisplay;
            }
        }
    }

    setChordName(chordName: string | null): void {
        const stable = this.chordStabilizer.update(
            chordName,
            performance.now(),
        );
        setText(this.chordBadge, stable ?? '');
        setData(this.chordBadge, 'empty', stable ? 'false' : 'true');
        this.chordBadge.title = stable
            ? `Detected chord across lanes: ${stable}`
            : '';
    }
}

/**
 * HTML chrome flanking an oscilloscope's waveform `<canvas>`:
 * crisp left voltage ticks (`5.0v / 0v / -5.0v`) and right diagnostic readout
 * (clickable `ROLL`/`TRIG` toggle, always-visible pitch/chord/`Freq unknown` line,
 * voltage stats, and single-pane timebase/range controls).
 */
export class ScopeChrome {
    readonly root: HTMLDivElement;
    readonly canvas: HTMLCanvasElement;
    private readonly plotArea: HTMLDivElement;
    private readonly triggerHandle: HTMLDivElement;
    private readonly triggerTag: HTMLSpanElement;
    private readonly tickTop: HTMLSpanElement;
    private readonly tickZero: HTMLSpanElement;
    private readonly tickBottom: HTMLSpanElement;
    private readonly modeBadge: HTMLButtonElement;
    private readonly modeLabel: HTMLSpanElement;
    private readonly singleBtn: HTMLButtonElement | null;
    private readonly rearmBtn: HTMLButtonElement | null;
    private readonly timebaseSelect: HTMLSelectElement | null;
    private readonly rangeSelect: HTMLSelectElement | null;
    private readonly polarityBtn: HTMLButtonElement | null;
    private readonly autoBtn: HTMLButtonElement | null;
    private readonly signalLine: HTMLDivElement;
    private readonly minVal: HTMLSpanElement;
    private readonly maxVal: HTMLSpanElement;
    private readonly ppVal: HTMLSpanElement;
    private timebaseSynced = true;
    private rangeSynced = true;
    private rangeBipolar = true;
    private rangeMagnitude = 5;
    private triggerRole: ScopeTriggerRole = 'self';
    private activeMode: ScopeActiveMode = 'roll';
    private triggerLevel: number | null = null;
    private draggingTrigger = false;
    private readonly showControls: boolean;
    private heightPx: number;
    private lastRange: [number, number] = [-5, 5];
    private readonly signalStabilizer = new ScopeSignalStabilizer();

    onToggleTriggerMode: (() => void) | null = null;
    onToggleSingleMode: (() => void) | null = null;
    onRearmSingle: (() => void) | null = null;
    onDragTriggerThreshold: ((volts: number) => void) | null = null;
    onCommitTriggerThreshold: ((volts: number) => void) | null = null;
    onWriteTrigger: ((value: ScopeTriggerEditValue) => void) | null = null;
    onAutoScale: (() => void) | null = null;
    onSelectTimebase:
        ((value: string, choice: ScopeTimebaseChoice) => void) | null = null;
    onWriteTimebase: ((timebase: ScopeTimebaseLiteral | null) => void) | null =
        null;
    onSelectRange: ((range: [number, number]) => void) | null = null;
    onWriteRange: ((range: [number, number] | null) => void) | null = null;
    onWriteAutoScale:
        | ((
              timebase: ScopeTimebaseLiteral | null,
              range: [number, number] | null,
              trigger: ScopeTriggerEditValue | null,
          ) => void)
        | null = null;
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

        // Left HTML voltage gutter
        const leftGutter = document.createElement('div');
        leftGutter.className = 'scope-gutter-left';
        this.tickTop = document.createElement('span');
        this.tickTop.className = 'scope-tick scope-tick-top';
        this.tickTop.textContent = formatVoltageTick(initialRange[1]);
        this.tickZero = document.createElement('span');
        this.tickZero.className = 'scope-tick scope-tick-zero';
        this.tickZero.textContent = '0v';
        this.tickZero.style.top = '50%';
        this.tickBottom = document.createElement('span');
        this.tickBottom.className = 'scope-tick scope-tick-bottom';
        this.tickBottom.textContent = formatVoltageTick(initialRange[0]);
        leftGutter.appendChild(this.tickTop);
        leftGutter.appendChild(this.tickZero);
        leftGutter.appendChild(this.tickBottom);
        this.updateZeroTick(initialRange[0], initialRange[1]);

        // Center waveform canvas + draggable trigger threshold overlay
        this.plotArea = document.createElement('div');
        this.plotArea.className = 'scope-plot-area';

        this.canvas = document.createElement('canvas');
        this.canvas.className = 'scope-canvas';
        this.canvas.style.height = `${heightPx}px`;

        this.triggerHandle = document.createElement('div');
        this.triggerHandle.className = 'scope-trigger-handle';
        this.triggerHandle.style.display = 'none';
        this.triggerHandle.title =
            'Drag vertically to adjust trigger threshold (double-click to reset)';
        const triggerArrow = document.createElement('span');
        triggerArrow.className = 'scope-trigger-arrow';
        this.triggerTag = document.createElement('span');
        this.triggerTag.className = 'scope-trigger-tag';
        this.triggerTag.textContent = '0.00v';
        this.triggerHandle.appendChild(triggerArrow);
        this.triggerHandle.appendChild(this.triggerTag);

        this.plotArea.appendChild(this.canvas);
        this.plotArea.appendChild(this.triggerHandle);

        const voltsFromClientY = (clientY: number): number => {
            const rect = this.plotArea.getBoundingClientRect();
            const relY = clientY - rect.top;
            const [minV, maxV] = this.lastRange;
            const plotH = Math.max(1, this.heightPx - 2 * SCOPE_PLOT_PAD_Y_CSS);
            const t = Math.max(
                0,
                Math.min(1, 1 - (relY - SCOPE_PLOT_PAD_Y_CSS) / plotH),
            );
            let volts = minV + t * (maxV - minV);
            if (
                minV < 0 &&
                maxV > 0 &&
                Math.abs(volts) < (maxV - minV) * 0.015
            ) {
                volts = 0;
            }
            return Math.round(volts * 100) / 100;
        };

        this.triggerHandle.addEventListener?.('mousedown', (e: MouseEvent) => {
            if (e.button !== 0) {
                return;
            }
            e.preventDefault();
            e.stopPropagation();
            this.draggingTrigger = true;
            setData(this.triggerHandle, 'dragging', 'true');
            let currentVolts = voltsFromClientY(e.clientY);
            this.triggerLevel = currentVolts;
            this.updateTriggerHandle();
            this.onDragTriggerThreshold?.(currentVolts);

            const onMove = (ev: MouseEvent) => {
                const nextVolts = voltsFromClientY(ev.clientY);
                if (nextVolts === currentVolts) {
                    return;
                }
                currentVolts = nextVolts;
                this.triggerLevel = nextVolts;
                this.updateTriggerHandle();
                this.onDragTriggerThreshold?.(nextVolts);
            };
            const onUp = () => {
                window.removeEventListener('mousemove', onMove);
                window.removeEventListener('mouseup', onUp);
                this.draggingTrigger = false;
                setData(this.triggerHandle, 'dragging', 'false');
                this.onCommitTriggerThreshold?.(currentVolts);
            };
            window.addEventListener('mousemove', onMove);
            window.addEventListener('mouseup', onUp);
        });

        this.triggerHandle.addEventListener?.('dblclick', (e: MouseEvent) => {
            e.preventDefault();
            e.stopPropagation();
            const [minV, maxV] = this.lastRange;
            const resetVolts =
                minV <= 0 && maxV >= 0
                    ? 0
                    : Math.round((minV + maxV) * 0.5 * 100) / 100;
            this.triggerLevel = resetVolts;
            this.updateTriggerHandle();
            this.onDragTriggerThreshold?.(resetVolts);
            this.onCommitTriggerThreshold?.(resetVolts);
        });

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

        const suppressBtn = (e: Event) => {
            e.stopPropagation();
            e.preventDefault();
        };
        const stopOnly = (e: Event) => {
            e.stopPropagation();
        };

        this.modeBadge.addEventListener?.('mousedown', suppressBtn);
        this.modeBadge.addEventListener?.('click', (e) => {
            e.stopPropagation();
            this.onToggleTriggerMode?.();
        });

        if (showControls) {
            const headerActions = document.createElement('div');
            headerActions.className = 'scope-header-actions';

            const rearmBtn = document.createElement('button');
            rearmBtn.type = 'button';
            rearmBtn.className = 'scope-overlay-btn scope-overlay-rearm';
            rearmBtn.textContent = '↻';
            rearmBtn.style.display = 'none';
            rearmBtn.title = 'Re-arm single-shot capture';
            rearmBtn.addEventListener?.('mousedown', suppressBtn);
            rearmBtn.addEventListener?.('click', (e) => {
                e.stopPropagation();
                this.onRearmSingle?.();
            });
            this.rearmBtn = rearmBtn;

            const singleBtn = document.createElement('button');
            singleBtn.type = 'button';
            singleBtn.className = 'scope-overlay-btn scope-overlay-single';
            singleBtn.textContent = 'Single';
            singleBtn.style.display = 'none';
            setData(singleBtn, 'active', 'false');
            singleBtn.title =
                'Single-shot trigger (capture one frame and hold)';
            singleBtn.addEventListener?.('mousedown', suppressBtn);
            singleBtn.addEventListener?.('click', (e) => {
                e.stopPropagation();
                this.onToggleSingleMode?.();
            });
            this.singleBtn = singleBtn;

            headerActions.appendChild(rearmBtn);
            headerActions.appendChild(singleBtn);
            headerRow.appendChild(headerActions);
        } else {
            this.singleBtn = null;
            this.rearmBtn = null;
        }
        this.refreshModeLabel();

        if (showControls) {
            const scaleGrid = document.createElement('div');
            scaleGrid.className = 'scope-scale-grid';

            const tb = buildTimebaseSelect(initialTimebase);
            this.timebaseSelect = tb.select;
            this.timebaseSynced = tb.hasExplicit;
            this.timebaseSelect.value = tb.initialValue;

            const rng = buildRangeSelect(initialRange);
            this.rangeSelect = rng.select;
            this.rangeSynced = rangeExplicit;
            this.rangeBipolar = rng.state.bipolar;
            this.rangeMagnitude = rng.state.magnitude;

            this.polarityBtn = document.createElement('button');
            this.polarityBtn.type = 'button';
            this.polarityBtn.className =
                'scope-overlay-btn scope-overlay-polarity';
            updatePolarityButton(this.polarityBtn, this.rangeBipolar);

            this.autoBtn = document.createElement('button');
            this.autoBtn.type = 'button';
            this.autoBtn.className = 'scope-overlay-btn scope-overlay-auto';
            this.autoBtn.textContent = 'Auto';
            this.autoBtn.title =
                'Auto-scale timebase and voltage range to the current signal';

            scaleGrid.appendChild(this.timebaseSelect);
            scaleGrid.appendChild(this.rangeSelect);
            scaleGrid.appendChild(this.polarityBtn);
            scaleGrid.appendChild(this.autoBtn);
            rightGutter.appendChild(scaleGrid);

            // Never preventDefault on <select> mousedown, or the native menu won't open.
            this.timebaseSelect.addEventListener?.('mousedown', stopOnly);
            this.timebaseSelect.addEventListener?.('click', stopOnly);
            this.timebaseSelect.addEventListener?.('change', () => {
                const next = this.timebaseSelect!.value;
                this.setTimebaseValue(next);
                const choice = parseTimebaseValue(next);
                this.onSelectTimebase?.(next, choice);
                this.onWriteTimebase?.(choiceToTimebaseLiteral(choice));
            });

            this.rangeSelect.addEventListener?.('mousedown', stopOnly);
            this.rangeSelect.addEventListener?.('click', stopOnly);
            this.rangeSelect.addEventListener?.('change', () => {
                const nextRange = parseRangeSelectValue(
                    this.rangeSelect!.value,
                    this.rangeBipolar,
                );
                if (!nextRange) {
                    return;
                }
                this.setRange(nextRange);
                this.onSelectRange?.(nextRange);
                this.onWriteRange?.(nextRange);
            });

            this.polarityBtn.addEventListener?.('mousedown', suppressBtn);
            this.polarityBtn.addEventListener?.('click', (e) => {
                e.stopPropagation();
                const nextBipolar = !this.rangeBipolar;
                const nextRange: [number, number] = nextBipolar
                    ? [-this.rangeMagnitude, this.rangeMagnitude]
                    : [0, this.rangeMagnitude];
                this.setRange(nextRange);
                this.onSelectRange?.(nextRange);
                this.onWriteRange?.(nextRange);
            });

            this.autoBtn.addEventListener?.('mousedown', suppressBtn);
            this.autoBtn.addEventListener?.('click', (e) => {
                e.stopPropagation();
                this.onAutoScale?.();
            });
        } else {
            this.timebaseSelect = null;
            this.rangeSelect = null;
            this.polarityBtn = null;
            this.autoBtn = null;
        }

        if (sideLabel) {
            setData(this.root, 'hasSide', 'true');
            const sideBadge = document.createElement('div');
            sideBadge.className = 'scope-side-badge';
            setData(sideBadge, 'side', sideLabel);
            sideBadge.textContent = sideLabel;
            this.root.appendChild(sideBadge);
        }
        this.root.appendChild(leftGutter);
        this.root.appendChild(this.plotArea);
        this.root.appendChild(rightGutter);

        CHROME_BY_CANVAS.set(this.canvas, this);
    }

    setHeight(heightPx: number): void {
        this.heightPx = heightPx;
        this.root.style.height = `${heightPx}px`;
        this.canvas.style.height = `${heightPx}px`;
        this.updateZeroTick(this.lastRange[0], this.lastRange[1]);
        this.updateTriggerHandle();
    }

    private updateTriggerHandle(): void {
        const show =
            this.triggerLevel !== null &&
            this.activeMode !== 'roll' &&
            this.triggerRole !== 'follower';
        const display = show ? '' : 'none';
        if (this.triggerHandle.style.display !== display) {
            this.triggerHandle.style.display = display;
        }
        if (!show || this.triggerLevel === null) {
            return;
        }
        const [minV, maxV] = this.lastRange;
        const h = this.heightPx;
        const plotH = Math.max(1, h - 2 * SCOPE_PLOT_PAD_Y_CSS);
        const span = Math.max(1e-6, maxV - minV);
        const rawY =
            SCOPE_PLOT_PAD_Y_CSS +
            plotH * (1 - (this.triggerLevel - minV) / span);
        const minY = SCOPE_PLOT_PAD_Y_CSS;
        const maxY = Math.max(minY, h - SCOPE_PLOT_PAD_Y_CSS);
        const clampedY = Math.max(minY, Math.min(maxY, rawY));
        const topPx = `${clampedY.toFixed(1)}px`;
        if (this.triggerHandle.style.top !== topPx) {
            this.triggerHandle.style.top = topPx;
        }
        const sign = this.triggerLevel >= 0.005 ? '+' : '';
        const text = `${sign}${this.triggerLevel.toFixed(2)}v`;
        setText(this.triggerTag, text);
    }

    private updateZeroTick(minV: number, maxV: number): void {
        const h = this.heightPx;
        const plotH = Math.max(1, h - 2 * SCOPE_PLOT_PAD_Y_CSS);
        const span = Math.max(1e-6, maxV - minV);
        const zeroY = SCOPE_PLOT_PAD_Y_CSS + plotH * (1 - (0 - minV) / span);
        const showZero = minV < 0 && maxV > 0 && zeroY >= 14 && h - zeroY >= 14;
        const zeroDisplay = showZero ? '' : 'none';
        if (this.tickZero.style.display !== zeroDisplay) {
            this.tickZero.style.display = zeroDisplay;
        }
        if (showZero) {
            const topPx = `${Math.round(zeroY)}px`;
            if (this.tickZero.style.top !== topPx) {
                this.tickZero.style.top = topPx;
            }
        }
    }

    setTimebaseValue(value: string): void {
        this.timebaseSynced = true;
        if (this.timebaseSelect) {
            ensureTimebaseOption(this.timebaseSelect, value);
            this.timebaseSelect.value = value;
        }
    }

    syncTimebaseFromStats(
        msPerFrame: number,
        timebaseLabel: string | null,
    ): void {
        if (this.timebaseSynced || !this.timebaseSelect) {
            return;
        }
        const value = statsToTimebaseValue(msPerFrame, timebaseLabel);
        if (!value) {
            return;
        }
        this.timebaseSynced = true;
        ensureTimebaseOption(this.timebaseSelect, value);
        this.timebaseSelect.value = value;
    }

    setRange(range: [number, number]): void {
        this.rangeSynced = true;
        this.lastRange = [range[0], range[1]];
        const state = decomposeRange(range);
        this.rangeBipolar = state.bipolar;
        this.rangeMagnitude = state.magnitude;
        if (this.rangeSelect && this.polarityBtn) {
            ensureOption(this.rangeSelect, state.value, state.label);
            this.rangeSelect.value = state.value;
            updatePolarityButton(this.polarityBtn, state.bipolar);
        }
        setText(this.tickTop, formatVoltageTick(range[1]));
        setText(this.tickBottom, formatVoltageTick(range[0]));
        this.updateZeroTick(range[0], range[1]);
        this.updateTriggerHandle();
    }

    syncRangeFromDefault(range: [number, number]): void {
        if (this.rangeSynced) {
            return;
        }
        this.setRange(range);
    }

    setTriggerRole(role: ScopeTriggerRole): void {
        this.triggerRole = role;
        setData(this.modeBadge, 'triggerRole', role);
        this.refreshModeLabel();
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

        const inTrig = this.activeMode !== 'roll';
        const isSingle =
            this.activeMode === 'arm' || this.activeMode === 'single';
        if (this.singleBtn) {
            const display = inTrig ? '' : 'none';
            if (this.singleBtn.style.display !== display) {
                this.singleBtn.style.display = display;
            }
            setData(this.singleBtn, 'active', isSingle ? 'true' : 'false');
            this.singleBtn.title = isSingle
                ? 'Single-shot active — click for continuous TRIG'
                : 'Single-shot trigger (capture one frame and hold)';
        }
        if (this.rearmBtn) {
            const rearmDisplay = this.activeMode === 'single' ? '' : 'none';
            if (this.rearmBtn.style.display !== rearmDisplay) {
                this.rearmBtn.style.display = rearmDisplay;
            }
        }
    }

    /** Update HTML gutters from the latest engine frame, touching DOM only on change. */
    update(readout: ScopeChromeReadout): void {
        const totalWidth = this.root.clientWidth;
        if (totalWidth > 0) {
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

        const [minV, maxV] = readout.range;
        this.lastRange = [minV, maxV];
        setText(this.tickTop, formatVoltageTick(maxV));
        setText(this.tickBottom, formatVoltageTick(minV));
        this.updateZeroTick(minV, maxV);

        const justFrozeSingle =
            this.activeMode !== 'single' && readout.activeMode === 'single';
        this.activeMode = readout.activeMode;
        this.refreshModeLabel();
        if (!this.draggingTrigger) {
            this.triggerLevel = readout.triggerLevel;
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
const GROUP_BAR_BY_CANVAS = new WeakMap<HTMLCanvasElement, ScopeGroupBar>();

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
