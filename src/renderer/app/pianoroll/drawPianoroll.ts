import type { PianorollColor } from '../../../shared/dsl/pianorollTypes';
import { noteName, type RollFrame, type RollTime } from './pianorollFrame';

/** A roll zone's height in CSS px. */
export const PIANOROLL_HEIGHT = 200;

/** Narrower rolls (CSS px) drop the stats column, as a scope does. */
const MIN_WIDTH_FOR_STATS = 360;

const RULER_HEIGHT = 16;
const CHORD_STRIP_HEIGHT = 20;
const KEYS_WIDTH = 34;
const STATS_WIDTH = 132;

/** Black keys by pitch class. */
const BLACK_KEYS = new Set([1, 3, 6, 8, 10]);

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
    bg: string;
    keyWhite: string;
    keyBlack: string;
    line: string;
    barLine: string;
    text: string;
    textMuted: string;
    textBright: string;
    accent: string;
    font: string;
}

/** The theme's colours for rolls, read once per frame. */
export function readRollColors(): RollColors {
    const styles = getComputedStyle(document.documentElement);
    const read = (name: string, fallback: string) =>
        styles.getPropertyValue(name).trim() || fallback;
    return {
        accent: read('--accent-primary', '#4ec9b0'),
        barLine: read('--border-default', '#2a2a2a'),
        bg: read('--bg-primary', '#0a0a0a'),
        font: read('--font-mono', '"Fira Code", monospace'),
        keyBlack: read('--bg-secondary', '#111111'),
        keyWhite: read('--bg-tertiary', '#161616'),
        line: read('--border-subtle', '#222222'),
        text: read('--text-secondary', '#888888'),
        textBright: read('--text-bright', '#cccccc'),
        textMuted: read('--text-muted', '#555555'),
    };
}

function noteOpacity(time: RollTime): number {
    return time === 'now' ? 1 : time === 'past' ? 0.55 : 0.6;
}

/** Draw `frame` on a roll canvas. */
export function drawPianoroll(
    canvas: HTMLCanvasElement,
    frame: RollFrame,
    options: { color: PianorollColor; lanes: number; colors: RollColors },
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
    const font = (size: number, weight = 400) =>
        `${weight} ${px(size)}px ${colors.font}`;

    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = colors.bg;
    ctx.globalAlpha = 0.65;
    ctx.fillRect(0, 0, w, h);
    ctx.globalAlpha = 1;

    const showStats = w / dpr >= MIN_WIDTH_FOR_STATS;
    const showChords = options.lanes > 1;
    const gridLeft = px(KEYS_WIDTH);
    const gridRight = w - (showStats ? px(STATS_WIDTH) : 0);
    const gridWidth = gridRight - gridLeft;
    const rulerBottom = px(RULER_HEIGHT);
    const chordBottom = rulerBottom + (showChords ? px(CHORD_STRIP_HEIGHT) : 0);
    const gridTop = chordBottom;
    const gridHeight = h - gridTop;
    if (gridWidth <= 0 || gridHeight <= 0) {
        return;
    }

    const { low, high, length } = frame;
    const rows = high - low + 1;
    const rowHeight = gridHeight / rows;
    const xOf = (bars: number) => gridLeft + (bars / length) * gridWidth;
    const yOf = (semitone: number) => gridTop + (high - semitone) * rowHeight;

    // Keys and the black-key lanes across the grid.
    ctx.font = font(9);
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'right';
    for (let s = low; s <= high; s++) {
        const y = yOf(s);
        const black = BLACK_KEYS.has(((s % 12) + 12) % 12);
        ctx.fillStyle = black ? colors.keyBlack : colors.keyWhite;
        ctx.fillRect(0, y, gridLeft - px(1), rowHeight);
        if (black) {
            ctx.fillRect(gridLeft, y, gridWidth, rowHeight);
        }
        if (((s % 12) + 12) % 12 === 0) {
            ctx.fillStyle = colors.barLine;
            ctx.fillRect(gridLeft, y + rowHeight - px(1), gridWidth, px(1));
            if (rowHeight >= px(6)) {
                ctx.fillStyle = colors.text;
                ctx.fillText(noteName(s), gridLeft - px(4), y + rowHeight / 2);
            }
        }
    }

    // Bar and beat lines, and the ruler.
    const barWidth = gridWidth / length;
    const beats = barWidth >= px(40) ? 4 : 1;
    const labelEvery = Math.max(1, Math.ceil(px(28) / barWidth));
    ctx.font = font(10);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    // Lines sit on the clock's bars and beats, so they travel with the notes.
    for (let k = 0; k / beats - frame.phase <= length; k++) {
        const at = k / beats - frame.phase;
        if (at < 0) {
            continue;
        }
        ctx.fillStyle = k % beats === 0 ? colors.barLine : colors.line;
        ctx.fillRect(Math.round(xOf(at)), rulerBottom, px(1), h - rulerBottom);
    }
    ctx.fillStyle = colors.text;
    const nowLabel = frame.playhead === null ? 'now' : null;
    const labelRight =
        gridRight - (nowLabel ? ctx.measureText(nowLabel).width + px(8) : 0);
    frame.bars.forEach((bar, i) => {
        const x = Math.round(xOf(bar.at)) + px(4);
        if (
            i % labelEvery === 0 &&
            x + ctx.measureText(bar.label).width <= labelRight
        ) {
            ctx.fillText(bar.label, x, rulerBottom / 2);
        }
    });
    if (nowLabel) {
        ctx.textAlign = 'right';
        ctx.fillText(nowLabel, gridRight - px(4), rulerBottom / 2);
    }
    ctx.fillStyle = colors.line;
    ctx.fillRect(0, rulerBottom - px(1), w, px(1));
    if (showChords) {
        ctx.fillRect(0, chordBottom - px(1), w, px(1));
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(gridLeft, rulerBottom, gridWidth, h - rulerBottom);
    ctx.clip();

    // Chord names along the strip.
    if (showChords) {
        ctx.font = font(11);
        ctx.textAlign = 'left';
        for (const chord of frame.chords) {
            const x = xOf(chord.start);
            const width = xOf(chord.end) - x;
            ctx.fillStyle =
                chord.time === 'now' ? colors.accent : colors.barLine;
            ctx.fillRect(x, rulerBottom, px(1), chordBottom - rulerBottom);
            if (width < px(16)) {
                continue;
            }
            ctx.save();
            ctx.beginPath();
            ctx.rect(x, rulerBottom, width - px(2), chordBottom - rulerBottom);
            ctx.clip();
            ctx.font = font(11, chord.time === 'now' ? 700 : 400);
            ctx.fillStyle =
                chord.time === 'now'
                    ? colors.textBright
                    : chord.time === 'past'
                      ? colors.text
                      : colors.textMuted;
            ctx.fillText(
                chord.name,
                x + px(4),
                (rulerBottom + chordBottom) / 2,
            );
            ctx.restore();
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
            y = gridTop;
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

    if (frame.playhead !== null) {
        ctx.fillStyle = colors.accent;
        ctx.fillRect(
            Math.round(xOf(frame.playhead)),
            rulerBottom,
            px(1),
            h - rulerBottom,
        );
    }
    ctx.restore();

    if (frame.notes.length === 0) {
        ctx.fillStyle = colors.textMuted;
        ctx.font = font(13);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('~', gridLeft + gridWidth / 2, gridTop + gridHeight / 2);
    }

    if (showStats) {
        ctx.fillStyle = colors.line;
        ctx.fillRect(gridRight, 0, px(1), h);
        const left = gridRight + px(12);
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        let y = px(10);
        if (frame.current) {
            ctx.fillStyle = colors.textBright;
            ctx.font = font(18, 700);
            ctx.fillText(frame.current.name, left, y, px(STATS_WIDTH - 20));
            y += px(26);
            if (frame.current.notes.length > 1) {
                ctx.fillStyle = colors.text;
                ctx.font = font(11);
                ctx.fillText(
                    frame.current.notes.join(' '),
                    left,
                    y,
                    px(STATS_WIDTH - 20),
                );
            }
        }
        ctx.font = font(11);
        ctx.fillStyle = colors.text;
        ctx.textBaseline = 'bottom';
        const lines = [
            `${options.lanes} ${options.lanes === 1 ? 'voice' : 'voices'}`,
            `${noteName(low)}–${noteName(high)}`,
            frame.playhead === null
                ? `${length} bars back`
                : `${length} ${length === 1 ? 'bar' : 'bars'}`,
        ];
        lines.forEach((line, i) => {
            ctx.fillText(
                line,
                left,
                h - px(10) - (lines.length - 1 - i) * px(16),
            );
        });
    }
}
