/**
 * Keeps the code around a literal still while a control writes it. The
 * literal holds a width no less than that of any text written so far, filled
 * out with blanks the model does not hold, so what follows it on the line
 * stays put until the drag ends.
 */
import {
    expressionOf,
    extractControls,
    isIncomplete,
    isRewritableLiteral,
} from '@shoreline/lang';
import { sliderLiteral } from '../../shared/dsl/sliderLiteral';
import type { SliderUnit } from '../../shared/dsl/sliderUnits';
import { Stickiness } from '../app/modelAnchors';
import { positionToVolts, sliderPositionCount } from '../app/sliderPositions';
import { rangeBetween, type BindableTextModel } from './yjsModelOps';
import type { TextEdit } from './yjsPreviewRegions';

/** The width held for one literal, which its decoration covers. */
export interface LiteralWidth {
    decorationId: string;
    /** The control writing the literal, as its previews name it. */
    owner: string;
    /** In characters. */
    width: number;
}

const BLANK = '\u00a0';
/** Monaco's InjectedTextCursorStops.Left: the cursor rests at the literal. */
const CURSOR_BEFORE = 2;

/** Literal writes that followed one another with no other change between. */
interface LiteralWrites {
    /** The model's version before the first. */
    from: number;
    /** The model's version after the last. */
    version: number;
    /** When the last was made. */
    at: number;
}

const lastWrites = new WeakMap<object, LiteralWrites>();

/** Milliseconds since a control last wrote a literal of `model`, or Infinity
 *  unless such writes are all that changed the text since its `version`. */
export function msSinceLiteralWrite(
    model: Pick<BindableTextModel, 'getVersionId'>,
    version: number,
): number {
    const writes = lastWrites.get(model);
    return writes?.version === model.getVersionId() && writes.from <= version
        ? performance.now() - writes.at
        : Infinity;
}

function isValueLiteral(text: string): boolean {
    const literal = expressionOf(text);
    return (
        literal !== null && !text.includes('\n') && isRewritableLiteral(literal)
    );
}

/** Positions holding the longest text of a slider with `count` steps. A note's
 *  name is longest within an octave of either end of the range, and a position
 *  past an end stands for that end. */
function positionsToMeasure(unit: SliderUnit, count: number): number[] {
    return unit === 'note'
        ? Array.from({ length: 12 }, (_, i) => [i, count - i]).flat()
        : Array.from({ length: count + 1 }, (_, i) => i);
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
 * control, and hold a width for each literal they replace with another.
 * Returns the widths the model holds, given those it does already.
 */
export function writeHoldingWidths(
    model: BindableTextModel,
    held: readonly LiteralWidth[],
    owner: string,
    edits: readonly TextEdit[],
    write: () => void,
): LiteralWidth[] {
    let source: string | null = null;
    const literals = edits.flatMap(({ end, start, text }, i) => {
        if (!isValueLiteral(text)) {
            return [];
        }
        const from = start - shiftBy(edits.slice(0, i), start);
        const at = model.getPositionAt(from);
        const before = held.find(({ decorationId }) => {
            const range = model.getDecorationRange(decorationId);
            return (
                range?.startLineNumber === at.lineNumber &&
                range.startColumn === at.column
            );
        });
        let width = before?.width;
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
                before,
                length: text.length,
                start: start + shiftBy(edits.slice(i + 1), start),
                width: Math.max(width, text.length),
            },
        ];
    });
    const version = model.getVersionId();
    const writes = lastWrites.get(model);
    write();
    if (literals.length === edits.length) {
        lastWrites.set(model, {
            at: performance.now(),
            from: writes?.version === version ? writes.from : version,
            version: model.getVersionId(),
        });
    }
    const replaced = literals.flatMap(({ before }) => before ?? []);
    const ids = model.deltaDecorations(
        replaced.map(({ decorationId }) => decorationId),
        literals.map(({ length, start, width }) => ({
            options: {
                after: {
                    content: BLANK.repeat(width - length),
                    cursorStops: CURSOR_BEFORE,
                },
                description: 'literal-width',
                stickiness: Stickiness.NeverGrows,
            },
            range: rangeBetween(model, start, start + length),
        })),
    );
    return [
        ...held.filter((width) => !replaced.includes(width)),
        ...literals.map(({ width }, i) => ({
            decorationId: ids[i],
            owner,
            width,
        })),
    ];
}

/** Let go of the widths held for the owners `isOver` names. Returns the
 *  others. */
export function releaseWidths(
    model: BindableTextModel | null,
    held: readonly LiteralWidth[],
    isOver: (owner: string) => boolean,
): readonly LiteralWidth[] {
    const over = held.filter(({ owner }) => isOver(owner));
    if (over.length === 0) {
        return held;
    }
    model?.deltaDecorations(
        over.map(({ decorationId }) => decorationId),
        [],
    );
    return held.filter((width) => !over.includes(width));
}
