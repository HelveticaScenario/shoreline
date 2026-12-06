import type { ScopeTimebaseLiteral } from '@shoreline/lang';
import { SCOPE_RANGE_STEPS, formatTimebase } from './scopeAutoRange';
import { setData, setText, stopOnly, suppressBtn } from './scopeChromeDom';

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
