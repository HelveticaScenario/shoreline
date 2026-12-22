/**
 * Keeps the code around a literal still while a control writes it. The
 * literal has a room at least as wide as any text written so far, filled out
 * with blanks the model does not hold, so what follows it on the line stays
 * put until the drag ends.
 */
import {
    expressionOf,
    extractControls,
    isIncomplete,
    signedNumericLiteral,
    stringLiteral,
} from '@shoreline/lang';
import { sliderLiteral } from '../../shared/dsl/sliderLiteral';
import type { SliderUnit } from '../../shared/dsl/sliderUnits';
import { Stickiness } from '../app/modelAnchors';
import { positionToVolts, sliderPositionCount } from '../app/sliderPositions';
import { rangeBetween, type BindableTextModel } from './yjsModelOps';
import type { TextEdit } from './yjsPreviewRegions';

/** The room of one literal, whose decoration covers the literal. */
export interface LiteralRoom {
    decorationId: string;
    /** The control writing the literal, as its previews name it. */
    owner: string;
    /** In characters. */
    width: number;
}

const BLANK = '\u00a0';
/** Monaco's InjectedTextCursorStops.Left: the cursor rests at the literal. */
const CURSOR_BEFORE = 2;

/** The model version each model's last literal write made, and when. */
const lastWrites = new WeakMap<object, { at: number; version: number }>();

/** Milliseconds since a control wrote a literal of `model`, or null when
 *  something else has changed the text since. */
export function msSinceLiteralWrite(
    model: Pick<BindableTextModel, 'getVersionId'>,
): number | null {
    const write = lastWrites.get(model);
    return write?.version === model.getVersionId()
        ? performance.now() - write.at
        : null;
}

function isValueLiteral(text: string): boolean {
    const literal = expressionOf(text);
    return (
        !text.includes('\n') &&
        (signedNumericLiteral(literal) !== null ||
            stringLiteral(literal) !== null)
    );
}

/** Positions holding the longest text of a slider with `count` steps. A note's
 *  name is longest within an octave of either end of the range. */
function positionsToMeasure(unit: SliderUnit, count: number): number[] {
    const every = unit !== 'note' || count < 24;
    return every
        ? Array.from({ length: count + 1 }, (_, i) => i)
        : Array.from({ length: 12 }, (_, i) => [i, count - i]).flat();
}

/** The longest text a `$slider` whose value starts at `offset` of `source`
 *  writes, or 0 when no slider's value does or its range is past counting. */
function widestSliderText(source: string, offset: number): number {
    if (!source.includes('$slider')) {
        return 0;
    }
    for (const slider of extractControls(source).sliders) {
        if (isIncomplete(slider) || slider.valueRange.start !== offset) {
            continue;
        }
        const { unit } = slider;
        const count = sliderPositionCount(slider);
        if (!Number.isSafeInteger(count)) {
            return 0;
        }
        const lengths = positionsToMeasure(unit, count).map((position) => {
            const volts = positionToVolts(position, slider);
            return sliderLiteral(unit, volts, source[offset]).text.length;
        });
        return Math.max(...lengths);
    }
    return 0;
}

/** How far edits that start before `start` move what is there. */
function shiftBy(edits: readonly TextEdit[], start: number): number {
    return edits
        .filter((edit) => edit.start < start)
        .reduce((sum, e) => sum + e.text.length - (e.end - e.start), 0);
}

/**
 * Run `write`, which makes sequential `edits` to `model` for `owner`'s
 * control, and make room for each literal they replace with another. Returns
 * the model's rooms, given those it has.
 */
export function writeWithRooms(
    model: BindableTextModel,
    rooms: readonly LiteralRoom[],
    owner: string,
    edits: readonly TextEdit[],
    write: () => void,
): LiteralRoom[] {
    let source: string | null = null;
    const literals = edits.flatMap(({ end, start, text }, i) => {
        if (!isValueLiteral(text)) {
            return [];
        }
        const from = start - shiftBy(edits.slice(0, i), start);
        const at = model.getPositionAt(from);
        const room = rooms.find(({ decorationId }) => {
            const range = model.getDecorationRange(decorationId);
            return (
                range?.startLineNumber === at.lineNumber &&
                range.startColumn === at.column
            );
        });
        let width = room?.width;
        if (width === undefined) {
            source ??= model.getValue();
            const replaced = source.slice(from, from + end - start);
            if (!isValueLiteral(replaced)) {
                return [];
            }
            width = Math.max(replaced.length, widestSliderText(source, from));
        }
        return [
            {
                length: text.length,
                room,
                start: start + shiftBy(edits.slice(i + 1), start),
                width: Math.max(width, text.length),
            },
        ];
    });
    write();
    if (literals.length === edits.length) {
        lastWrites.set(model, {
            at: performance.now(),
            version: model.getVersionId(),
        });
    }
    const replaced = literals.flatMap(({ room }) => room ?? []);
    const ids = model.deltaDecorations(
        replaced.map((room) => room.decorationId),
        literals.map(({ length, start, width }) => ({
            options: {
                after: {
                    content: BLANK.repeat(width - length),
                    cursorStops: CURSOR_BEFORE,
                },
                description: 'literal-room',
                stickiness: Stickiness.NeverGrows,
            },
            range: rangeBetween(model, start, start + length),
        })),
    );
    return [
        ...rooms.filter((room) => !replaced.includes(room)),
        ...literals.map(({ width }, i) => ({
            decorationId: ids[i],
            owner,
            width,
        })),
    ];
}

/** Close the rooms of the owners `isOver` names. Returns the others. */
export function closeRooms(
    model: BindableTextModel | null,
    rooms: readonly LiteralRoom[],
    isOver: (owner: string) => boolean,
): readonly LiteralRoom[] {
    const over = rooms.filter(({ owner }) => isOver(owner));
    if (over.length === 0) {
        return rooms;
    }
    model?.deltaDecorations(
        over.map((room) => room.decorationId),
        [],
    );
    return rooms.filter((room) => !over.includes(room));
}
