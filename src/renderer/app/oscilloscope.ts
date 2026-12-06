import type {
    ScopeActiveMode,
    ScopeBufferKey,
    ScopeLane,
    ScopeMode,
} from '@modular/core';

function formatTriggerSource(src?: ScopeLane): string {
    return src
        ? `:trigsrc=${src.moduleId}:${src.portName}:${src.lane}:${src.side ?? 0}`
        : '';
}

export const scopeBufferKeyToString = (key: ScopeBufferKey): string => {
    const trigger = key.triggerThreshold
        ? `${key.triggerThreshold[0]}:${key.triggerThreshold[1]}`
        : 'none';
    const div = key.timebaseDivision ? `:div=${key.timebaseDivision}` : '';
    const trigSrc = formatTriggerSource(key.triggerSource);
    const headless = key.headless ? ':headless' : '';
    return `:module:${key.moduleId}:${key.portName}:${key.lane}:${key.side ?? 0}:${key.msPerFrame}:${trigger}${div}${trigSrc}${headless}`;
};

export const scopeBufferKeyFromLane = (
    lane: ScopeLane,
    msPerFrame: number,
    triggerThreshold?: [number, ScopeMode],
    triggerSource?: ScopeLane,
    timebaseDivision?: string,
    headless?: boolean,
): string =>
    scopeBufferKeyToString({
        headless: headless ? true : undefined,
        lane: lane.lane,
        moduleId: lane.moduleId,
        msPerFrame,
        portName: lane.portName,
        side: lane.side,
        timebaseDivision,
        triggerSource,
        triggerThreshold,
    });

export interface ScopeColors {
    bg: string;
    border: string;
    muted: string;
    accent: string;
}

export function readScopeColors(): ScopeColors {
    const styles = getComputedStyle(document.documentElement);
    return {
        bg: styles.getPropertyValue('--bg-primary').trim() || '#0a0a0a',
        border: styles.getPropertyValue('--border-subtle').trim() || '#222222',
        muted: styles.getPropertyValue('--text-muted').trim() || '#555555',
        accent: styles.getPropertyValue('--accent-primary').trim() || '#4ec9b0',
    };
}

/** Complementary tints for additional overlaid lanes (stereo R or poly voices). */
const EXTRA_LANE_COLORS = [
    '#f0a45d',
    '#b48ead',
    '#6cb6ff',
    '#e06c75',
    '#8fbcbb',
    '#e5c07b',
];

const TRIGGER_LINE_COLOR = '#e5b567';

/** Vertical padding (CSS px) shared between the canvas plot and the left HTML voltage gutter. */
export const SCOPE_PLOT_PAD_Y_CSS = 6;

export interface ScopeDrawOptions {
    range: [number, number];
    colors: ScopeColors;
    stats: {
        min: number;
        max: number;
        peakToPeak: number;
        /** Per lane, in display columns: see `ScopeStats.triggerOffset`. */
        triggerOffset: number[];
        /** Per lane, how many display columns span the plot (up to 1024). */
        displaySamples?: number[];
        /** Per lane inclusive start column of populated samples (`0..=displaySamples`). */
        validStart?: number[];
        /** Per lane exclusive end column of populated samples (`validStart..=displaySamples`). */
        validEnd?: number[];
        /** Per lane active acquisition mode (`trig` | `roll` | `wait` | `arm` | `single`). */
        activeMode?: ScopeActiveMode[];
        /** Active trigger threshold in volts when triggered. */
        triggerLevel?: number | null;
        /** Per-lane decimated min envelope when `window_samples > display_samples`. */
        envelopeMin?: (Float32Array | undefined)[];
        /** Per-lane decimated max envelope when `window_samples > display_samples`. */
        envelopeMax?: (Float32Array | undefined)[];
    };
}

function laneColor(laneIndex: number, accent: string): string {
    if (laneIndex === 0) {
        return accent;
    }
    return EXTRA_LANE_COLORS[(laneIndex - 1) % EXTRA_LANE_COLORS.length];
}

export const drawOscilloscope = (
    lanes: Float32Array[],
    canvas: HTMLCanvasElement,
    options: ScopeDrawOptions,
) => {
    const ctx = canvas.getContext('2d');
    if (!ctx) {
        return;
    }

    const { range = [-5, 5], stats, colors } = options;
    const [minVoltage, maxVoltage] = range;
    const w = canvas.width;
    const h = canvas.height;
    if (w <= 0 || h <= 0) {
        return;
    }

    const bgColor = colors.bg;
    const borderColor = colors.border;
    const mutedColor = colors.muted;
    const accentColor = colors.accent;

    // Semi-transparent fill so the video backdrop reads through.
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = bgColor;
    ctx.globalAlpha = 0.65;
    ctx.fillRect(0, 0, w, h);
    ctx.globalAlpha = 1;

    const dpr = window.devicePixelRatio || 1;
    const padY = SCOPE_PLOT_PAD_Y_CSS * dpr;
    const plotTop = padY;
    const plotBottom = h - padY;
    const plotHeight = Math.max(1, plotBottom - plotTop);

    const voltageRange = Math.max(1e-6, maxVoltage - minVoltage);
    const pixelsPerVolt = plotHeight / voltageRange;
    const voltageToY = (v: number): number => {
        const clamped = Math.max(minVoltage, Math.min(maxVoltage, v));
        return plotBottom - (clamped - minVoltage) * pixelsPerVolt;
    };
    const zeroY = voltageToY(0);

    // Draw reference lines
    ctx.strokeStyle = borderColor;
    ctx.lineWidth = Math.max(1, Math.round(dpr));
    ctx.setLineDash([]);

    // 0V baseline (solid if within range)
    if (minVoltage <= 0 && maxVoltage >= 0) {
        const y0 = Math.round(zeroY) + 0.5;
        ctx.beginPath();
        ctx.moveTo(0, y0);
        ctx.lineTo(w, y0);
        ctx.stroke();
    }

    // +maxVoltage and minVoltage lines - dashed
    ctx.setLineDash([4 * dpr, 4 * dpr]);
    const yTop = Math.round(plotTop) + 0.5;
    const yBot = Math.round(plotBottom) - 0.5;
    ctx.beginPath();
    ctx.moveTo(0, yTop);
    ctx.lineTo(w, yTop);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(0, yBot);
    ctx.lineTo(w, yBot);
    ctx.stroke();
    ctx.setLineDash([]);

    // Trigger level marker line
    const trigLevel = stats.triggerLevel;
    if (
        trigLevel !== undefined &&
        trigLevel !== null &&
        Number.isFinite(trigLevel) &&
        trigLevel >= minVoltage &&
        trigLevel <= maxVoltage
    ) {
        const trigY = voltageToY(trigLevel);
        ctx.save();
        ctx.strokeStyle = TRIGGER_LINE_COLOR;
        ctx.globalAlpha = 0.45;
        ctx.lineWidth = 1 * dpr;
        ctx.setLineDash([2 * dpr, 3 * dpr]);
        ctx.beginPath();
        ctx.moveTo(0, trigY);
        ctx.lineTo(w, trigY);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
    }

    // Handle empty data
    if (
        !lanes ||
        lanes.length === 0 ||
        lanes.every((lane) => lane.length === 0)
    ) {
        ctx.fillStyle = mutedColor;
        ctx.font = `${13 * dpr}px "Fira Code", monospace`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('~', w / 2, zeroY);
        return;
    }

    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    const strokeSeries = (
        series: Float32Array,
        start: number,
        end: number,
        offsetX: number,
        stepX: number,
    ) => {
        ctx.beginPath();
        let penDown = false;
        for (let i = start; i < end; i++) {
            const v = series[i];
            if (!Number.isFinite(v)) {
                penDown = false;
                continue;
            }
            const x = offsetX + stepX * i;
            const y = voltageToY(v);
            if (!penDown) {
                ctx.moveTo(x, y);
                penDown = true;
            } else {
                ctx.lineTo(x, y);
            }
        }
        ctx.stroke();
    };

    for (const [lane, data] of lanes.entries()) {
        if (!data || data.length < 2) {
            continue;
        }

        const requestedCount = stats.displaySamples?.[lane] ?? 1024;
        const sampleCount = Math.max(2, Math.min(requestedCount, data.length));
        const validStart = Math.max(
            0,
            Math.min(sampleCount, stats.validStart?.[lane] ?? 0),
        );
        const validEnd = Math.max(
            validStart,
            Math.min(sampleCount, stats.validEnd?.[lane] ?? sampleCount),
        );
        if (validEnd - validStart < 2) {
            continue;
        }
        const mode = stats.activeMode?.[lane] ?? 'roll';
        const stepX = w / (sampleCount - 1);
        const offsetX =
            mode === 'roll' ? 0 : (stats.triggerOffset[lane] ?? 0) * stepX;

        const color = laneColor(lane, accentColor);
        const envMin = stats.envelopeMin?.[lane];
        const envMax = stats.envelopeMax?.[lane];
        const hasEnvelope =
            Boolean(envMin) &&
            Boolean(envMax) &&
            envMin!.length === data.length &&
            envMax!.length === data.length;

        if (hasEnvelope) {
            // Smooth min/max envelope band: fill the true peak-to-trough region
            // and stroke the upper and lower contours cleanly.
            ctx.save();
            ctx.fillStyle = color;
            ctx.globalAlpha = lanes.length > 1 ? 0.28 : 0.38;
            ctx.beginPath();
            let started = false;
            for (let i = validStart; i < validEnd; i++) {
                const v = envMax![i];
                if (!Number.isFinite(v)) {
                    continue;
                }
                const x = offsetX + stepX * i;
                const y = voltageToY(v);
                if (!started) {
                    ctx.moveTo(x, y);
                    started = true;
                } else {
                    ctx.lineTo(x, y);
                }
            }
            if (started) {
                for (let i = validEnd - 1; i >= validStart; i--) {
                    const v = envMin![i];
                    if (!Number.isFinite(v)) {
                        continue;
                    }
                    ctx.lineTo(offsetX + stepX * i, voltageToY(v));
                }
                ctx.closePath();
                ctx.fill();
            }
            ctx.restore();

            ctx.save();
            ctx.strokeStyle = color;
            ctx.globalAlpha = lanes.length > 1 ? 0.85 : 0.95;
            ctx.lineWidth = 1.25 * dpr;
            strokeSeries(envMax!, validStart, validEnd, offsetX, stepX);
            strokeSeries(envMin!, validStart, validEnd, offsetX, stepX);
            ctx.restore();
        } else {
            ctx.save();
            ctx.strokeStyle = color;
            ctx.globalAlpha = lanes.length > 1 ? 0.88 : 1.0;
            ctx.lineWidth = 1.5 * dpr;
            strokeSeries(data, validStart, validEnd, offsetX, stepX);
            ctx.restore();
        }
    }

    ctx.restore();
};
