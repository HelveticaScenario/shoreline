/** What the performance view shows of a `.pianoroll()`: the whole roll, as the
 *  editor lays it out. */
import type { PianorollDef } from '../../shared/dsl/pianorollTypes';
import { isBlackKey, pitchClass } from '../../shared/dsl/sliderUnits';
import { paintPianoroll } from '../app/pianoroll/drawPianoroll';
import type { LastPianoroll } from '../app/pianoroll/pianorollCanvases';
import {
    CELL_PADDING,
    CHORD_STRIP_HEIGHT,
    LABEL_INSET,
    NOW_LABEL_WIDTH,
    PIANOROLL_HEIGHT,
    RULER_HEIGHT,
    keyLabels,
    labelSlide,
    rollFacts,
    rulerBars,
} from '../app/pianoroll/pianorollChrome';
import type { RollFrame } from '../app/pianoroll/pianorollFrame';
import { tokens } from '../design';
import type { BlockPicture } from './inlineBlocks';
import {
    paintText,
    paintWithin,
    textWidth,
    type TextLook,
    wrapWords,
} from './paintText';

const KEYS_WIDTH = 34;
const STATS_WIDTH = 148;
const STATS_PADDING = 12;
const STATS_ROW = 16;
/** A roll narrower than this gives its stats' room to the notes. */
const MIN_WIDTH_WITH_STATS = 376;
const GRID_TOP = RULER_HEIGHT + CHORD_STRIP_HEIGHT;

const { accent, bg, border, text } = tokens.color;

/** Paints a strip cell's edge and its label, which slides along the cell. */
function paintCell(
    ctx: CanvasRenderingContext2D,
    label: string,
    left: number,
    width: number,
    height: number,
    look: TextLook & { edge: string },
): void {
    ctx.fillStyle = look.edge;
    ctx.fillRect(left, 0, 1, height);
    const slide = labelSlide(left, width, textWidth(ctx, label, look));
    paintWithin(ctx, left, 0, width, height, () => {
        paintText(ctx, label, slide + LABEL_INSET, height / 2, look);
    });
}

function paintRuler(
    ctx: CanvasRenderingContext2D,
    frame: RollFrame,
    width: number,
): void {
    const barWidth = width / frame.length;
    const right = width - (frame.playhead === null ? NOW_LABEL_WIDTH : 0);
    const bars = rulerBars(frame.from, right, frame.barPeriod, barWidth);
    const look = {
        color: text.secondary,
        edge: border.default,
        size: 'sm',
    } as const;
    bars.forEach((bar, i) => {
        const left = (bar - frame.from) * barWidth;
        const end =
            i + 1 < bars.length
                ? Math.min((bars[i + 1] - frame.from) * barWidth, right)
                : right;
        const label = frame.barLabel(bar);
        paintCell(ctx, label, left, end - left, RULER_HEIGHT, look);
    });
    if (frame.playhead === null) {
        paintText(ctx, 'now', width - CELL_PADDING, RULER_HEIGHT / 2, {
            ...look,
            align: 'right',
        });
    }
}

function paintChords(
    ctx: CanvasRenderingContext2D,
    frame: RollFrame,
    width: number,
): void {
    const barWidth = width / frame.length;
    for (const { end, name, start, time } of frame.chords) {
        const cellWidth = (end - start) * barWidth;
        const now = time === 'now';
        const look = {
            bold: now,
            color: now
                ? text.primary
                : time === 'past'
                  ? text.secondary
                  : text.tertiary,
            edge: now ? accent.primary : border.default,
            size: 'sm',
        } as const;
        // A name cut short reads as noise, so one that cannot fit is left out.
        if (textWidth(ctx, name, look) <= cellWidth - LABEL_INSET) {
            const left = start * barWidth;
            paintCell(ctx, name, left, cellWidth, CHORD_STRIP_HEIGHT, look);
        }
    }
}

function paintKeys(
    ctx: CanvasRenderingContext2D,
    { high, low }: RollFrame,
    height: number,
): void {
    const rowHeight = height / (high - low + 1);
    for (let semitone = low; semitone <= high; semitone++) {
        const y = (high - semitone) * rowHeight;
        ctx.fillStyle = isBlackKey(semitone) ? bg.secondary : bg.tertiary;
        ctx.fillRect(0, y, KEYS_WIDTH, rowHeight);
        if (pitchClass(semitone) === 0) {
            ctx.fillStyle = border.default;
            ctx.fillRect(0, y + rowHeight - 1, KEYS_WIDTH, 1);
        }
    }
    for (const label of keyLabels(low, high, height)) {
        const midY = label.top + label.height / 2;
        paintText(ctx, label.name, KEYS_WIDTH - 4, midY, {
            align: 'right',
            color: text.secondary,
        });
    }
}

function paintStats(
    ctx: CanvasRenderingContext2D,
    frame: RollFrame,
    lanes: number,
    height: number,
): void {
    const maxWidth = STATS_WIDTH - 2 * STATS_PADDING;
    const { current } = frame;
    if (current) {
        paintText(ctx, current.name, STATS_PADDING, 22, {
            bold: true,
            color: text.primary,
            maxWidth,
            size: 'xl',
        });
    }
    if (current && current.notes.length > 1) {
        const look = { color: text.secondary, maxWidth, size: 'sm' } as const;
        const notes = current.notes.join(' ');
        wrapWords(ctx, notes, maxWidth, look).forEach((line, i) => {
            paintText(ctx, line, STATS_PADDING, 46 + i * STATS_ROW, look);
        });
    }
    const facts = rollFacts(frame, lanes);
    facts.forEach((fact, i) => {
        const y = height - 14 - (facts.length - 1 - i) * STATS_ROW;
        paintText(ctx, fact, STATS_PADDING, y, {
            color: text.secondary,
            maxWidth,
            size: 'sm',
        });
    });
}

/** The picture of `def`'s roll at `last`, or of an empty one before it plays. */
export function pianorollPicture(
    def: PianorollDef,
    last: LastPianoroll | undefined,
): BlockPicture {
    return {
        height: () => PIANOROLL_HEIGHT,
        paint: (ctx, width, height) => {
            const statsWidth = width >= MIN_WIDTH_WITH_STATS ? STATS_WIDTH : 0;
            const gridWidth = width - KEYS_WIDTH - statsWidth;
            const gridHeight = height - GRID_TOP;
            if (last && last.frame.length > 0) {
                const { frame } = last;
                paintKeysAndGrid(ctx, last, gridWidth, gridHeight);
                paintWithin(ctx, KEYS_WIDTH, 0, gridWidth, RULER_HEIGHT, () =>
                    paintRuler(ctx, frame, gridWidth),
                );
                paintWithin(
                    ctx,
                    KEYS_WIDTH,
                    RULER_HEIGHT,
                    gridWidth,
                    CHORD_STRIP_HEIGHT,
                    () => paintChords(ctx, frame, gridWidth),
                );
                paintWithin(
                    ctx,
                    width - statsWidth,
                    0,
                    statsWidth,
                    height,
                    () => paintStats(ctx, frame, def.lanes, height),
                );
            }
            if (!last || last.frame.notes.length === 0) {
                paintText(
                    ctx,
                    '~',
                    KEYS_WIDTH + gridWidth / 2,
                    GRID_TOP + gridHeight / 2,
                    { align: 'center', color: text.tertiary, size: 'base' },
                );
            }
            ctx.fillStyle = border.subtle;
            ctx.fillRect(0, RULER_HEIGHT - 1, KEYS_WIDTH + gridWidth, 1);
            ctx.fillRect(0, GRID_TOP - 1, KEYS_WIDTH + gridWidth, 1);
            ctx.fillRect(KEYS_WIDTH - 1, 0, 1, height);
            if (statsWidth > 0) {
                ctx.fillRect(width - statsWidth, 0, 1, height);
            }
        },
    };
}

function paintKeysAndGrid(
    ctx: CanvasRenderingContext2D,
    { beatsPerBar, color, frame }: LastPianoroll,
    gridWidth: number,
    gridHeight: number,
): void {
    paintWithin(ctx, 0, GRID_TOP, KEYS_WIDTH, gridHeight, () =>
        paintKeys(ctx, frame, gridHeight),
    );
    paintWithin(ctx, KEYS_WIDTH, GRID_TOP, gridWidth, gridHeight, () =>
        paintPianoroll(
            ctx,
            { height: gridHeight, pixelRatio: 1, width: gridWidth },
            frame,
            { beatsPerBar, color },
        ),
    );
}
