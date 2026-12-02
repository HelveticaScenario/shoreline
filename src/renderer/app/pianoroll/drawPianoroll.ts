import type { PianorollColor } from '../../../shared/dsl/pianorollTypes';
import { isBlackKey, pitchClass } from '../../../shared/dsl/sliderUnits';
import { readCssColor } from '../../inlinePanel/canvas';
import type { RollFrame, RollTime } from './pianorollFrame';

/** Bar width (CSS px) from which beats get lines of their own. */
const MIN_BAR_WIDTH_FOR_BEATS = 40;

/** Smallest spacing (CSS px) between consecutive bar lines. */
const MIN_BAR_LINE_SPACING = 4;

/**
 * One hue per voice for `color: 'rainbow'`: alike in lightness and chroma, so
 * no voice stands out, and light enough to read on every theme's ground.
 */
const RAINBOW = [
    'oklch(0.80 0.12 175)',
    'oklch(0.76 0.13 245)',
    'oklch(0.74 0.15 305)',
    'oklch(0.72 0.16 20)',
    'oklch(0.85 0.13 88)',
    'oklch(0.78 0.14 140)',
];

export interface RollColors {
    blackKey: string;
    line: string;
    barLine: string;
    accent: string;
    trace: string;
}

/** The theme's colours for rolls, read once per frame. */
export function readRollColors(): RollColors {
    const styles = getComputedStyle(document.documentElement);
    return {
        accent: readCssColor(styles, '--accent-primary', '#4ec9b0'),
        barLine: readCssColor(styles, '--border-default', '#2a2a2a'),
        blackKey: readCssColor(styles, '--bg-secondary', '#111111'),
        line: readCssColor(styles, '--border-subtle', '#222222'),
        trace: readCssColor(styles, '--text-bright', '#ffffff'),
    };
}

function noteOpacity(time: RollTime): number {
    return time === 'now' ? 1 : time === 'past' ? 0.55 : 0.6;
}

/** Draw `frame`'s grid and notes on a roll canvas, a line on each beat of a `beatsPerBar` bar. */
export function drawPianoroll(
    canvas: HTMLCanvasElement,
    frame: RollFrame,
    options: { color: PianorollColor; colors: RollColors; beatsPerBar: number },
): void {
    const ctx = canvas.getContext('2d');
    if (!ctx) {
        return;
    }
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.width;
    const h = canvas.height;
    const { colors } = options;
    const px = (n: number) => n * dpr;
    ctx.clearRect(0, 0, w, h);

    const { low, high, length } = frame;
    const rowHeight = h / (high - low + 1);
    const xOf = (bars: number) => (bars / length) * w;
    const yOf = (semitone: number) => (high - semitone) * rowHeight;

    // Black-key lanes, and a line under each C.
    for (let s = low; s <= high; s++) {
        if (isBlackKey(s)) {
            ctx.fillStyle = colors.blackKey;
            ctx.fillRect(0, yOf(s), w, rowHeight);
        }
        if (pitchClass(s) === 0) {
            ctx.fillStyle = colors.barLine;
            ctx.fillRect(0, yOf(s) + rowHeight - px(1), w, px(1));
        }
    }

    // Lines sit on the clock's bars and beats, so they travel with the notes.
    const barPx = w / length;
    const barStep = Math.max(1, Math.ceil(px(MIN_BAR_LINE_SPACING) / barPx));
    if (barStep > 1) {
        const firstBar = Math.ceil(frame.from / barStep) * barStep;
        ctx.fillStyle = colors.barLine;
        for (let bar = firstBar; bar - frame.from <= length; bar += barStep) {
            ctx.fillRect(Math.round(xOf(bar - frame.from)), 0, px(1), h);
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
            ctx.fillStyle = k % beats === 0 ? colors.barLine : colors.line;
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
                : colors.accent;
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
    ctx.fillStyle = colors.trace;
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
        ctx.fillStyle = colors.accent;
        ctx.fillRect(Math.round(xOf(frame.playhead)), 0, px(1), h);
    }
}
