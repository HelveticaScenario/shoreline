import type { ScopeActiveMode } from '@modular/core';
import './scopeChrome.css';
import { SCOPE_GROUP_BAR_HEIGHT } from '../../shared/dsl/scopeConstants';
import type {
    ScopeConfigPatch,
    ScopeTimebaseLiteral,
} from '../dsl/scopeSourceEdit';
import { SCOPE_PLOT_PAD_Y_CSS } from './oscilloscope';
import {
    SCOPE_RANGE_STEPS,
    formatTimebase,
    formatVoltageTick,
} from './scopeAutoRange';
import {
    ScopeChordStabilizer,
    ScopeSignalStabilizer,
} from './scopeSignalStabilizer';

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

const suppressBtn = (e: Event) => {
    e.stopPropagation();
    e.preventDefault();
};

const stopOnly = (e: Event) => {
    e.stopPropagation();
};

function parseTimebaseValue(value: string): ScopeTimebaseLiteral {
    if (value === 'div:beat') {
        return 'beat';
    }
    if (value === 'div:bar') {
        return 'bar';
    }
    if (value.startsWith('ms:')) {
        const ms = Number(value.slice(3));
        if (Number.isFinite(ms) && ms > 0) {
            return ms;
        }
    }
    return 500;
}

function timebaseToValue(tb: ScopeTimebaseLiteral): string {
    if (tb === 'beat' || tb === 'bar') {
        return `div:${tb}`;
    }
    return `ms:${Math.max(1, Math.round(tb))}`;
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
    // Replace any prior dynamic option so repeated Auto clicks never accumulate stale entries.
    for (const opt of existing) {
        if (opt.dataset?.custom === 'true') {
            opt.remove();
        }
    }
    const custom = document.createElement('option');
    custom.value = value;
    custom.textContent = label;
    if (custom.dataset) {
        custom.dataset.custom = 'true';
    }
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
    ensureOption(select, value, formatTimebase(ms));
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

function updatePolarityButton(btn: HTMLButtonElement, bipolar: boolean): void {
    setText(btn, bipolar ? '±' : '+');
    setData(btn, 'polarity', bipolar ? 'bipolar' : 'unipolar');
    btn.title = bipolar
        ? 'Bipolar (±V) — click to switch to unipolar (0..+V)'
        : 'Unipolar (0..+V) — click to switch to bipolar (±V)';
}

/**
 * Shared scale controls (`Timebase`, `Range`, polarity toggle, and unified
 * `Auto` button) composed into both `ScopeGroupBar` (split) and `ScopeChrome`
 * (single-pane).
 */
class ScopeScaleControls {
    readonly timebaseSelect: HTMLSelectElement;
    readonly rangeSelect: HTMLSelectElement;
    readonly polarityBtn: HTMLButtonElement;
    readonly autoBtn: HTMLButtonElement;
    private timebaseSynced: boolean;
    private rangeSynced: boolean;
    private rangeBipolar: boolean;
    private rangeMagnitude: number;

    constructor(
        initialTimebase: ScopeTimebaseLiteral | undefined,
        initialRange: [number, number],
        rangeExplicit: boolean,
        handlers: {
            onSelectTimebase: (timebase: ScopeTimebaseLiteral) => void;
            onSelectRange: (range: [number, number]) => void;
            onAutoScale: () => void;
        },
    ) {
        const tbSelect = document.createElement('select');
        tbSelect.className = 'scope-overlay-btn scope-overlay-timebase';
        tbSelect.title = 'Scope timebase';
        for (const preset of TIMEBASE_PRESETS) {
            const opt = document.createElement('option');
            opt.value = preset.value;
            opt.textContent = preset.label;
            tbSelect.appendChild(opt);
        }
        let initialTbValue = DEFAULT_TIMEBASE_VALUE;
        let hasExplicitTb = false;
        if (initialTimebase === 'beat' || initialTimebase === 'bar') {
            initialTbValue = `div:${initialTimebase}`;
            hasExplicitTb = true;
        } else if (
            typeof initialTimebase === 'number' &&
            Number.isFinite(initialTimebase) &&
            initialTimebase > 0
        ) {
            initialTbValue = `ms:${initialTimebase}`;
            ensureTimebaseOption(tbSelect, initialTbValue);
            hasExplicitTb = true;
        }
        tbSelect.value = initialTbValue;
        this.timebaseSelect = tbSelect;
        this.timebaseSynced = hasExplicitTb;

        const rngSelect = document.createElement('select');
        rngSelect.className = 'scope-overlay-btn scope-overlay-range';
        rngSelect.title = 'Scope voltage range';
        for (const preset of RANGE_PRESETS) {
            const opt = document.createElement('option');
            opt.value = preset.value;
            opt.textContent = preset.label;
            rngSelect.appendChild(opt);
        }
        const rngState = decomposeRange(initialRange);
        ensureOption(rngSelect, rngState.value, rngState.label);
        rngSelect.value = rngState.value;
        this.rangeSelect = rngSelect;
        this.rangeSynced = rangeExplicit;
        this.rangeBipolar = rngState.bipolar;
        this.rangeMagnitude = rngState.magnitude;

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

        // Never preventDefault on <select> mousedown, or the native menu won't open.
        this.timebaseSelect.addEventListener?.('mousedown', stopOnly);
        this.timebaseSelect.addEventListener?.('click', stopOnly);
        this.timebaseSelect.addEventListener?.('change', () => {
            const tb = parseTimebaseValue(this.timebaseSelect.value);
            this.setTimebase(tb);
            handlers.onSelectTimebase(tb);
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
            handlers.onSelectRange(nextRange);
        });

        this.polarityBtn.addEventListener?.('mousedown', suppressBtn);
        this.polarityBtn.addEventListener?.('click', (e) => {
            e.stopPropagation();
            const nextBipolar = !this.rangeBipolar;
            const nextRange: [number, number] = nextBipolar
                ? [-this.rangeMagnitude, this.rangeMagnitude]
                : [0, this.rangeMagnitude];
            this.setRange(nextRange);
            handlers.onSelectRange(nextRange);
        });

        this.autoBtn.addEventListener?.('mousedown', suppressBtn);
        this.autoBtn.addEventListener?.('click', (e) => {
            e.stopPropagation();
            handlers.onAutoScale();
        });
    }

    setTimebase(timebase: ScopeTimebaseLiteral): void {
        const value = timebaseToValue(timebase);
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
}

/**
 * Shared single-shot controls (`Single` toggle + `↻` re-arm button) composed
 * into both `ScopeGroupBar` and single-pane `ScopeChrome`.
 */
class ScopeSingleControls {
    readonly singleBtn: HTMLButtonElement;
    readonly rearmBtn: HTMLButtonElement;

    constructor(handlers: {
        onToggleSingleMode: () => void;
        onRearmSingle: () => void;
    }) {
        this.singleBtn = document.createElement('button');
        this.singleBtn.type = 'button';
        this.singleBtn.className = 'scope-overlay-btn scope-overlay-single';
        this.singleBtn.textContent = 'Single';
        this.singleBtn.style.display = 'none';
        setData(this.singleBtn, 'active', 'false');
        this.singleBtn.title =
            'Single-shot trigger (capture one frame and hold)';
        this.singleBtn.addEventListener?.('mousedown', suppressBtn);
        this.singleBtn.addEventListener?.('click', (e) => {
            e.stopPropagation();
            handlers.onToggleSingleMode();
        });

        this.rearmBtn = document.createElement('button');
        this.rearmBtn.type = 'button';
        this.rearmBtn.className = 'scope-overlay-btn scope-overlay-rearm';
        this.rearmBtn.textContent = '↻';
        this.rearmBtn.style.display = 'none';
        this.rearmBtn.title = 'Re-arm single-shot capture';
        this.rearmBtn.addEventListener?.('mousedown', suppressBtn);
        this.rearmBtn.addEventListener?.('click', (e) => {
            e.stopPropagation();
            handlers.onRearmSingle();
        });
    }

    setActiveMode(mode: ScopeActiveMode): void {
        const inTrig = mode !== 'roll';
        const isSingle = mode === 'arm' || mode === 'single';
        const singleDisplay = inTrig ? '' : 'none';
        if (this.singleBtn.style.display !== singleDisplay) {
            this.singleBtn.style.display = singleDisplay;
        }
        setData(this.singleBtn, 'active', isSingle ? 'true' : 'false');
        this.singleBtn.title = isSingle
            ? 'Single-shot active — click for continuous TRIG'
            : 'Single-shot trigger (capture one frame and hold)';

        const rearmDisplay = mode === 'single' ? '' : 'none';
        if (this.rearmBtn.style.display !== rearmDisplay) {
            this.rearmBtn.style.display = rearmDisplay;
        }
    }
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
    private readonly triggerHandle: HTMLDivElement;
    private readonly triggerTag: HTMLSpanElement;
    private readonly tickTop: HTMLSpanElement;
    private readonly tickZero: HTMLSpanElement;
    private readonly tickBottom: HTMLSpanElement;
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
    private triggerLevel: number | null = null;
    private draggingTrigger = false;
    private activeDragCleanup: (() => void) | null = null;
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
            this.activeDragCleanup?.();

            this.draggingTrigger = true;
            setData(this.triggerHandle, 'dragging', 'true');
            const startY = e.clientY;
            let currentVolts = this.triggerLevel ?? voltsFromClientY(e.clientY);
            let moved = false;

            const finish = (commit: boolean) => {
                if (typeof window !== 'undefined') {
                    window.removeEventListener('mousemove', onMove);
                    window.removeEventListener('mouseup', onUp);
                    window.removeEventListener('blur', onBlur);
                }
                this.activeDragCleanup = null;
                this.draggingTrigger = false;
                setData(this.triggerHandle, 'dragging', 'false');
                if (commit && moved) {
                    this.onCommitTriggerThreshold?.(currentVolts);
                } else if (!commit && moved) {
                    this.onCancelTriggerThreshold?.();
                }
            };
            const onMove = (ev: MouseEvent) => {
                if (!moved && Math.abs(ev.clientY - startY) < 2) {
                    return;
                }
                const nextVolts = voltsFromClientY(ev.clientY);
                if (moved && nextVolts === currentVolts) {
                    return;
                }
                moved = true;
                currentVolts = nextVolts;
                this.triggerLevel = nextVolts;
                this.updateTriggerHandle();
                this.onDragTriggerThreshold?.(nextVolts);
            };
            const onUp = () => finish(true);
            const onBlur = () => finish(false);

            this.activeDragCleanup = () => finish(false);
            if (typeof window !== 'undefined') {
                window.addEventListener('mousemove', onMove);
                window.addEventListener('mouseup', onUp);
                window.addEventListener('blur', onBlur);
            }
        });

        this.triggerHandle.addEventListener?.('dblclick', (e: MouseEvent) => {
            e.preventDefault();
            e.stopPropagation();
            const [minV, maxV] = this.lastRange;
            const resetVolts =
                minV < 0 && maxV > 0
                    ? 0
                    : Math.round((minV + maxV) * 0.5 * 100) / 100;
            this.triggerLevel = resetVolts;
            this.updateTriggerHandle();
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
        this.root.appendChild(leftGutter);
        this.root.appendChild(this.plotArea);
        this.root.appendChild(rightGutter);

        CHROME_BY_CANVAS.set(this.canvas, this);
    }

    /** Clean up any active window listeners (e.g. if disposed mid-drag). */
    dispose(): void {
        this.activeDragCleanup?.();
    }

    /** True while the user is actively dragging the trigger threshold handle. */
    isDraggingTrigger(): boolean {
        return this.draggingTrigger;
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
        const level =
            Math.abs(this.triggerLevel) < 0.005 ? 0 : this.triggerLevel;
        const sign = level >= 0.005 ? '+' : '';
        const text = `${sign}${level.toFixed(2)}v`;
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
        setText(this.tickTop, formatVoltageTick(range[1]));
        setText(this.tickBottom, formatVoltageTick(range[0]));
        this.updateZeroTick(range[0], range[1]);
    }

    setRange(range: [number, number]): void {
        this.scaleControls?.setRange(range);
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
