import type { ScopeTimebase } from '../../shared/dsl/scopeConstants';
import { makeButton, makeSelect, setData, setText } from './scopeChromeDom';
import { SCOPE_RANGE_STEPS, formatTimebase } from './scopeFormat';

const DEFAULT_TIMEBASE_VALUE = 'ms:500';

const TIMEBASE_VALUES: readonly ScopeTimebase[] = [
    1,
    2,
    5,
    10,
    20,
    50,
    100,
    200,
    500,
    1000,
    2000,
    'beat',
    'bar',
];

function timebaseToValue(tb: ScopeTimebase): string {
    return typeof tb === 'string'
        ? `div:${tb}`
        : `ms:${Math.max(1, Math.round(tb))}`;
}

function timebaseLabel(tb: ScopeTimebase): string {
    return typeof tb === 'string'
        ? `1 ${tb}`
        : formatTimebase(Math.max(1, Math.round(tb)));
}

const TIMEBASE_PRESETS = TIMEBASE_VALUES.map((tb) => ({
    label: timebaseLabel(tb),
    value: timebaseToValue(tb),
}));

const RANGE_PRESETS = SCOPE_RANGE_STEPS.map((volts) => ({
    label: `${volts}V`,
    value: `v:${volts}`,
}));

function parseTimebaseValue(value: string): ScopeTimebase {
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

function statsToTimebase(
    msPerFrame: number,
    label: string | null,
): ScopeTimebase | null {
    if (label === '1 bar') {
        return 'bar';
    }
    if (label === '1 beat') {
        return 'beat';
    }
    if (Number.isFinite(msPerFrame) && msPerFrame > 0) {
        return Math.max(1, Math.round(msPerFrame));
    }
    return null;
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

interface DecomposedRange {
    bipolar: boolean;
    magnitude: number;
    value: string;
    label: string;
}

function decomposeRange(range: [number, number]): DecomposedRange {
    const [lo, hi] = range;
    const isUnipolar = Math.abs(lo) < 1e-6 && hi > 0;
    const isSymmetricBipolar = lo < 0 && Math.abs(lo + hi) < 1e-6;
    if (isUnipolar || isSymmetricBipolar) {
        const mag = Math.round(hi * 100) / 100;
        return {
            bipolar: isSymmetricBipolar,
            label: `${mag}V`,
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
export class ScopeScaleControls {
    readonly timebaseSelect: HTMLSelectElement;
    readonly rangeSelect: HTMLSelectElement;
    readonly polarityBtn: HTMLButtonElement;
    readonly autoBtn: HTMLButtonElement;
    private timebaseSynced = false;
    private rangeSynced = false;
    private rangeBipolar = true;
    private rangeMagnitude = 5;

    constructor(
        initialTimebase: ScopeTimebase | undefined,
        initialRange: [number, number],
        rangeExplicit: boolean,
        handlers: {
            onSelectTimebase: (timebase: ScopeTimebase) => void;
            onSelectRange: (range: [number, number]) => void;
            onAutoScale: () => void;
        },
    ) {
        this.timebaseSelect = makeSelect({
            className:
                'scope-overlay-btn scope-overlay-select scope-overlay-timebase',
            onChange: (value) => {
                const tb = parseTimebaseValue(value);
                this.setTimebase(tb);
                handlers.onSelectTimebase(tb);
            },
            options: TIMEBASE_PRESETS,
            title: 'Scope timebase',
        });

        this.rangeSelect = makeSelect({
            className:
                'scope-overlay-btn scope-overlay-select scope-overlay-range',
            onChange: (value) => {
                const nextRange = parseRangeSelectValue(
                    value,
                    this.rangeBipolar,
                );
                if (!nextRange) {
                    return;
                }
                this.setRange(nextRange);
                handlers.onSelectRange(nextRange);
            },
            options: RANGE_PRESETS,
            title: 'Scope voltage range',
        });

        this.polarityBtn = makeButton({
            className: 'scope-overlay-btn scope-overlay-polarity',
            onClick: () => {
                const nextBipolar = !this.rangeBipolar;
                const nextRange: [number, number] = nextBipolar
                    ? [-this.rangeMagnitude, this.rangeMagnitude]
                    : [0, this.rangeMagnitude];
                this.setRange(nextRange);
                handlers.onSelectRange(nextRange);
            },
        });
        this.reset(initialTimebase, initialRange, rangeExplicit);

        this.autoBtn = makeButton({
            className: 'scope-overlay-btn scope-overlay-auto',
            onClick: () => handlers.onAutoScale(),
            text: 'Auto',
            title: 'Auto-scale timebase, voltage range, and trigger mode to the current signal',
        });
    }

    /**
     * Show the configured timebase and range. Unconfigured ones follow the
     * engine's stats and the default range until set.
     */
    reset(
        timebase: ScopeTimebase | undefined,
        range: [number, number],
        rangeExplicit: boolean,
    ): void {
        if (timebase === undefined) {
            this.timebaseSelect.value = DEFAULT_TIMEBASE_VALUE;
            this.timebaseSynced = false;
        } else {
            this.setTimebase(timebase);
        }
        this.setRange(range);
        this.rangeSynced = rangeExplicit;
    }

    setTimebase(timebase: ScopeTimebase): void {
        const value = timebaseToValue(timebase);
        this.timebaseSynced = true;
        if (typeof timebase === 'number') {
            ensureOption(this.timebaseSelect, value, timebaseLabel(timebase));
        }
        this.timebaseSelect.value = value;
    }

    syncTimebaseFromStats(msPerFrame: number, label: string | null): void {
        if (this.timebaseSynced) {
            return;
        }
        const tb = statsToTimebase(msPerFrame, label);
        if (tb !== null) {
            this.setTimebase(tb);
        }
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
        if (!this.rangeSynced) {
            this.setRange(range);
        }
    }
}
