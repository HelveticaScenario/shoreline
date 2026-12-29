import type { ScopeStats } from '@modular/core';
import { tokens } from '../design';
import type { PlotArea } from '../inlinePanel/canvas';

const EXTRA_LANE_COLORS = tokens.color.viz.scopeLanes;

const TRIGGER_LINE_COLOR = tokens.color.viz.scopeTrigger;

/** Vertical padding (CSS px) shared between the canvas plot and the left HTML voltage gutter. */
export const SCOPE_PLOT_PAD_Y_CSS = 6;

/** Map a voltage `v` to its Y coordinate within `[padY .. height - padY]`. */
export function voltageToPlotY(
    volts: number,
    minV: number,
    maxV: number,
    height: number,
    padY = SCOPE_PLOT_PAD_Y_CSS,
): number {
    const plotH = Math.max(1, height - 2 * padY);
    const span = Math.max(1e-6, maxV - minV);
    return padY + plotH * (1 - (volts - minV) / span);
}

export interface ScopeTraceLane {
    data: Float32Array;
    stats: ScopeStats;
}

export interface ScopeDrawOptions {
    range: [number, number];
    triggerLevel?: number | null;
}

function laneColor(laneIndex: number): string {
    if (laneIndex === 0) {
        return tokens.color.accent.primary;
    }
    return EXTRA_LANE_COLORS[(laneIndex - 1) % EXTRA_LANE_COLORS.length];
}

export const drawOscilloscope = (
    lanes: ReadonlyArray<ScopeTraceLane>,
    canvas: HTMLCanvasElement,
    options: ScopeDrawOptions,
) => {
    const ctx = canvas.getContext('2d');
    const { height, width } = canvas;
    if (!ctx || width <= 0 || height <= 0) {
        return;
    }

    // Semi-transparent fill so the video backdrop reads through.
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = tokens.color.bg.primary;
    ctx.globalAlpha = 0.65;
    ctx.fillRect(0, 0, width, height);
    ctx.globalAlpha = 1;
    paintOscilloscope(
        ctx,
        { height, pixelRatio: window.devicePixelRatio || 1, width },
        lanes,
        options,
    );
};

/** Paint `lanes` and the voltage lines over whatever `area` holds. */
export function paintOscilloscope(
    ctx: CanvasRenderingContext2D,
    { height: h, pixelRatio: dpr, width: w }: PlotArea,
    lanes: ReadonlyArray<ScopeTraceLane>,
    { range, triggerLevel }: ScopeDrawOptions,
): void {
    const [minVoltage, maxVoltage] = range;
    const padY = SCOPE_PLOT_PAD_Y_CSS * dpr;
    const plotTop = padY;
    const plotBottom = h - padY;

    const voltageToY = (v: number): number =>
        voltageToPlotY(
            Math.max(minVoltage, Math.min(maxVoltage, v)),
            minVoltage,
            maxVoltage,
            h,
            padY,
        );
    const zeroY = voltageToY(0);

    // Draw reference lines
    ctx.strokeStyle = tokens.color.border.subtle;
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
    if (
        triggerLevel !== undefined &&
        triggerLevel !== null &&
        Number.isFinite(triggerLevel) &&
        triggerLevel >= minVoltage &&
        triggerLevel <= maxVoltage
    ) {
        const trigY = voltageToY(triggerLevel);
        ctx.save();
        ctx.strokeStyle = TRIGGER_LINE_COLOR;
        ctx.globalAlpha = 0.45;
        ctx.lineWidth = 1 * dpr;
        ctx.setLineDash([2 * dpr, 3 * dpr]);
        ctx.beginPath();
        ctx.moveTo(0, trigY);
        ctx.lineTo(w, trigY);
        ctx.stroke();
        ctx.restore();
    }

    // Handle empty data
    if (lanes.length === 0 || lanes.every((lane) => lane.data.length === 0)) {
        ctx.fillStyle = tokens.color.text.muted;
        ctx.font = `${14 * dpr}px ${tokens.font.mono}`;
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

    for (const [laneIndex, { data, stats }] of lanes.entries()) {
        if (data.length < 2) {
            continue;
        }

        const sampleCount = Math.max(
            2,
            Math.min(stats.displaySamples || 1024, data.length),
        );
        const validStart = Math.max(
            0,
            Math.min(sampleCount, stats.validStart ?? 0),
        );
        const validEnd = Math.max(
            validStart,
            Math.min(sampleCount, stats.validEnd ?? sampleCount),
        );
        if (validEnd - validStart < 2) {
            continue;
        }
        const stepX = w / (sampleCount - 1);
        const offsetX =
            stats.activeMode === 'roll'
                ? 0
                : (stats.triggerOffset ?? 0) * stepX;

        const color = laneColor(laneIndex);
        const envMin = stats.envelopeMin;
        const envMax = stats.envelopeMax;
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
}
