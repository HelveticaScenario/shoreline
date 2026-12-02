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
    return `:module:${key.moduleId}:${key.portName}:${key.lane}:${key.side ?? 0}:${key.msPerFrame}:${trigger}${div}${trigSrc}`;
};

export const scopeBufferKeyFromLane = (
    lane: ScopeLane,
    msPerFrame: number,
    triggerThreshold?: [number, ScopeMode],
    triggerSource?: ScopeLane,
    timebaseDivision?: string,
): string => {
    const trigger = triggerThreshold
        ? `${triggerThreshold[0]}:${triggerThreshold[1]}`
        : 'none';
    const div = timebaseDivision ? `:div=${timebaseDivision}` : '';
    const trigSrc = formatTriggerSource(triggerSource);
    return `:module:${lane.moduleId}:${lane.portName}:${lane.lane}:${lane.side ?? 0}:${msPerFrame}:${trigger}${div}${trigSrc}`;
};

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
        readOffset: number[];
        /** Per lane, in samples: see `ScopeStats.triggerOffset`. */
        triggerOffset: number[];
        /** Per lane, how many samples from the 1024-sample buffer span the plot. */
        displaySamples?: number[];
        /** Per lane inclusive start column of populated samples (`0..=displaySamples`). */
        validStart?: number[];
        /** Per lane exclusive end column of populated samples (`validStart..=displaySamples`). */
        validEnd?: number[];
        /** Per lane active acquisition mode (`trig` | `roll` | `wait`). */
        activeMode?: ScopeActiveMode[];
        /** Active trigger threshold in volts when triggered. */
        triggerLevel?: number | null;
        /** Per-lane decimated min envelope when `skip_rate > 0`. */
        envelopeMin?: (Float32Array | undefined)[];
        /** Per-lane decimated max envelope when `skip_rate > 0`. */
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

    // Trigger level marker line + left-edge pointer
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
        const rawReadOffset = stats.readOffset[lane] ?? 0;
        const startOffset =
            mode === 'roll'
                ? (rawReadOffset + 1 + data.length - sampleCount) % data.length
                : rawReadOffset % data.length;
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
            // and stroke the upper and lower contours cleanly (avoiding jagged
            // per-bucket vertical zig-zags).
            ctx.save();
            ctx.fillStyle = color;
            ctx.globalAlpha = lanes.length > 1 ? 0.28 : 0.38;
            ctx.beginPath();
            for (let i = validStart; i < validEnd; i++) {
                const idx = (i + startOffset) % data.length;
                const x = offsetX + stepX * i;
                const y = voltageToY(envMax![idx]);
                if (i === validStart) {
                    ctx.moveTo(x, y);
                } else {
                    ctx.lineTo(x, y);
                }
            }
            for (let i = validEnd - 1; i >= validStart; i--) {
                const idx = (i + startOffset) % data.length;
                const x = offsetX + stepX * i;
                const y = voltageToY(envMin![idx]);
                ctx.lineTo(x, y);
            }
            ctx.closePath();
            ctx.fill();
            ctx.restore();

            ctx.save();
            ctx.strokeStyle = color;
            ctx.globalAlpha = lanes.length > 1 ? 0.85 : 0.95;
            ctx.lineWidth = 1.25 * dpr;

            // Upper contour
            ctx.beginPath();
            for (let i = validStart; i < validEnd; i++) {
                const idx = (i + startOffset) % data.length;
                const x = offsetX + stepX * i;
                const y = voltageToY(envMax![idx]);
                if (i === validStart) {
                    ctx.moveTo(x, y);
                } else {
                    ctx.lineTo(x, y);
                }
            }
            ctx.stroke();

            // Lower contour
            ctx.beginPath();
            for (let i = validStart; i < validEnd; i++) {
                const idx = (i + startOffset) % data.length;
                const x = offsetX + stepX * i;
                const y = voltageToY(envMin![idx]);
                if (i === validStart) {
                    ctx.moveTo(x, y);
                } else {
                    ctx.lineTo(x, y);
                }
            }
            ctx.stroke();
            ctx.restore();
        } else {
            ctx.save();
            ctx.strokeStyle = color;
            ctx.globalAlpha = lanes.length > 1 ? 0.88 : 1.0;
            ctx.lineWidth = 1.5 * dpr;
            ctx.beginPath();
            for (let i = validStart; i < validEnd; i++) {
                const idx = (i + startOffset) % data.length;
                const x = offsetX + stepX * i;
                const y = voltageToY(data[idx]);
                if (i === validStart) {
                    ctx.moveTo(x, y);
                } else {
                    ctx.lineTo(x, y);
                }
            }
            ctx.stroke();
            ctx.restore();
        }
    }

    ctx.restore();
};
