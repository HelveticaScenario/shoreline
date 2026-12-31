import type { PianorollColor } from '../../../shared/dsl/pianorollTypes';
import { isBlackKey, pitchClass } from '../../../shared/dsl/sliderUnits';
import { tokens } from '../../design';
import type { PlotArea } from '../../inlinePanel/canvas';
import type { RollFrame, RollTime } from './pianorollFrame';

/** Bar width (CSS px) from which beats get lines of their own. */
const MIN_BAR_WIDTH_FOR_BEATS = 40;

/** Smallest spacing (CSS px) between consecutive bar lines. */
const MIN_BAR_LINE_SPACING = 4;

/** Room each bar number takes on the ruler (CSS px), matching `pianorollChrome`. */
const BAR_LABEL_WIDTH = 28;

/** Smallest divisor of `n` that is at least `min` (for positive integers). */
function smallestDivisorAtLeast(n: number, min: number): number {
    if (min <= 1) {
        return 1;
    }
    if (min >= n) {
        return n;
    }
    let upper = n;
    const limit = Math.floor(Math.sqrt(n));
    for (let d = 1; d <= limit; d++) {
        if (n % d !== 0) {
            continue;
        }
        if (d >= min) {
            return d;
        }
        const q = n / d;
        if (q >= min && q < upper) {
            upper = q;
        }
    }
    return upper;
}

const RAINBOW = tokens.color.viz.pianorollRainbow;

function noteOpacity(time: RollTime): number {
    return time === 'now' ? 1 : time === 'past' ? 0.55 : 0.6;
}

export interface RollLook {
    color: PianorollColor;
    beatsPerBar: number;
}

/** Draw `frame`'s grid and notes on a roll canvas, a line on each beat of a `beatsPerBar` bar. */
export function drawPianoroll(
    canvas: HTMLCanvasElement,
    frame: RollFrame,
    options: RollLook,
): void {
    const ctx = canvas.getContext('2d');
    const { height, width } = canvas;
    if (!ctx || width <= 0 || height <= 0 || !(frame.length > 0)) {
        return;
    }
    ctx.clearRect(0, 0, width, height);
    paintPianoroll(
        ctx,
        { height, pixelRatio: window.devicePixelRatio || 1, width },
        frame,
        options,
    );
}

/** Paint `frame`'s grid and notes, as `drawPianoroll` does, over whatever `area` holds. */
export function paintPianoroll(
    ctx: CanvasRenderingContext2D,
    { height: h, pixelRatio: dpr, width: w }: PlotArea,
    frame: RollFrame,
    options: RollLook,
): void {
    const { low, high, length } = frame;
    const { bg, border, accent, text } = tokens.color;
    const px = (n: number) => n * dpr;

    const rowHeight = h / (high - low + 1);
    const xOf = (bars: number) => (bars / length) * w;
    const yOf = (semitone: number) => (high - semitone) * rowHeight;

    // Black-key lanes, and a line under each C.
    for (let s = low; s <= high; s++) {
        if (isBlackKey(s)) {
            ctx.fillStyle = bg.secondary;
            ctx.fillRect(0, yOf(s), w, rowHeight);
        }
        if (pitchClass(s) === 0) {
            ctx.fillStyle = border.default;
            ctx.fillRect(0, yOf(s) + rowHeight - px(1), w, px(1));
        }
    }

    // Lines sit on the clock's bars and beats, so they travel with the notes.
    const barPx = w / length;
    const rawStep = Math.max(1, Math.ceil(px(MIN_BAR_LINE_SPACING) / barPx));
    if (rawStep > 1) {
        const cssBarWidth = barPx / dpr;
        const rulerEvery = Math.max(
            1,
            Math.ceil(BAR_LABEL_WIDTH / cssBarWidth),
        );
        const period =
            frame.barPeriod !== null &&
            Number.isInteger(frame.barPeriod) &&
            frame.barPeriod > 0
                ? frame.barPeriod
                : null;
        const uniform = period === null || rulerEvery >= period;
        const rulerStep = uniform
            ? period !== null
                ? Math.ceil(rulerEvery / period) * period
                : rulerEvery
            : rulerEvery;
        const barStep = smallestDivisorAtLeast(rulerStep, rawStep);
        ctx.fillStyle = border.default;
        if (uniform) {
            const firstBar = Math.ceil(frame.from / barStep) * barStep;
            for (let bar = firstBar; bar - frame.from <= length;) {
                ctx.fillRect(Math.round(xOf(bar - frame.from)), 0, px(1), h);
                const nextBar = bar + barStep;
                if (nextBar <= bar) {
                    break;
                }
                bar = nextBar;
            }
        } else {
            const startPeriod = Math.floor(frame.from / period) * period;
            const offsetInPeriod = Math.max(0, frame.from - startPeriod);
            const inPeriod = Math.ceil(offsetInPeriod / barStep) * barStep;
            let bar =
                inPeriod === 0 || inPeriod + barStep <= period
                    ? startPeriod + inPeriod
                    : startPeriod + period;
            for (; bar - frame.from <= length;) {
                ctx.fillRect(Math.round(xOf(bar - frame.from)), 0, px(1), h);
                const pStart = Math.floor(bar / period) * period;
                const nextInPeriod = bar - pStart + barStep;
                const nextBar =
                    nextInPeriod + barStep <= period
                        ? bar + barStep
                        : pStart + period;
                if (nextBar <= bar) {
                    break;
                }
                bar = nextBar;
            }
        }
    } else {
        const beats =
            barPx >= px(MIN_BAR_WIDTH_FOR_BEATS) ? options.beatsPerBar : 1;
        const phase = frame.from - Math.floor(frame.from);
        for (let k = 0; k / beats - phase <= length; k++) {
            const at = k / beats - phase;
            if (at < 0) {
                continue;
            }
            ctx.fillStyle = k % beats === 0 ? border.default : border.subtle;
            ctx.fillRect(Math.round(xOf(at)), 0, px(1), h);
        }
    }

    // Notes; one beyond a pinned range sits as a stub on the edge it left by.
    const noteHeight = Math.max(px(2), rowHeight - px(2));
    for (const note of frame.notes) {
        const x = xOf(Math.max(0, note.start));
        const right = xOf(Math.min(length, note.end));
        const width = Math.max(px(1), right - x - px(1));
        const color =
            options.color === 'rainbow'
                ? RAINBOW[note.lane % RAINBOW.length]
                : accent.primary;
        let y = yOf(note.semitone) + (rowHeight - noteHeight) / 2;
        let height = noteHeight;
        if (note.semitone > high) {
            y = 0;
            height = px(3);
        } else if (note.semitone < low) {
            y = h - px(3);
            height = px(3);
        }
        ctx.globalAlpha = noteOpacity(note.time);
        if (note.time === 'next') {
            ctx.strokeStyle = color;
            ctx.lineWidth = px(1);
            ctx.setLineDash([px(3), px(2)]);
            ctx.strokeRect(
                x + px(0.5),
                y + px(0.5),
                width - px(1),
                height - px(1),
            );
            ctx.setLineDash([]);
        } else {
            ctx.fillStyle = color;
            ctx.fillRect(x, y, width, height);
        }
    }
    ctx.globalAlpha = 1;

    // The exact pitch: centred on a key's row when in tune. Each bin spans
    // its lowest to highest pitch, stretched to meet the bin before it, so a
    // pitch moving faster than a bin still draws one unbroken line.
    const pitchY = (semitone: number) =>
        Math.min(h, Math.max(0, (high - semitone + 0.5) * rowHeight));
    const thickness = px(1.5);
    ctx.fillStyle = text.primary;
    ctx.globalAlpha = 0.85;
    for (const trace of frame.trace) {
        const binWidth = Math.max(px(1), xOf(trace.width));
        for (const [first, ...spans] of trace.runs) {
            for (let i = 0; i * 2 < spans.length; i++) {
                const lowest = spans[i * 2];
                const highest = spans[i * 2 + 1];
                const x = xOf(trace.start + (first + i) * trace.width);
                const top =
                    i > 0 ? Math.max(highest, spans[i * 2 - 2]) : highest;
                const bottom =
                    i > 0 ? Math.min(lowest, spans[i * 2 - 1]) : lowest;
                if (x + binWidth < 0 || x > w) {
                    continue;
                }
                const y = pitchY(top) - thickness / 2;
                ctx.fillRect(
                    x,
                    y,
                    binWidth,
                    pitchY(bottom) - y + thickness / 2,
                );
            }
        }
    }
    ctx.globalAlpha = 1;

    if (frame.playhead !== null) {
        ctx.fillStyle = accent.primary;
        ctx.fillRect(Math.round(xOf(frame.playhead)), 0, px(1), h);
    }
}
