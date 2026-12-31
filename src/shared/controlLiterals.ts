/**
 * The literals a control writes. Once they are found in a patch, a later move of
 * the control replaces their text without reading the patch again.
 */
import {
    type EqField,
    eqLiteralSpans,
    expressionOf,
    isRewritableLiteral,
    formatControlValue,
    keyframeLiteralSpans,
    type FieldLiteral,
    type KeyframeLiteral,
    type SourceEdit,
    type SourceSpan,
} from '@shoreline/lang';
import {
    isStrictNumericLiteral,
    toFieldLiteral,
    validateKeyframeStructuralOp,
    validateSerializedEqField,
    type SliderScale,
} from './controlCommitValidation';
import { sliderLiteral } from './dsl/sliderLiteral';
import type {
    MixerControlAction,
    SemanticControlIntent,
    SerializedKeyframesOp,
} from './sessionTypes';

type EqIntent = Extract<SemanticControlIntent, { kind: 'eq' }>;
type EqSet = Extract<EqIntent['ops'][number], { kind: 'set' }>;

/** The new text of each literal, given the character its text opens with. */
export type LiteralTexts = ReadonlyMap<string, FieldLiteral>;

/** Where each literal is, or null for one that the code holds as other code. */
export type LiteralPlaces = ReadonlyMap<string, SourceSpan | null>;

/** The key of the literal of a control that has only one. */
const VALUE = 'value';

const eqKey = ({ field, index }: { index: number; field: EqField }) =>
    `${index}:${field}`;

function eqTexts({ laneOp, ops }: EqIntent): LiteralTexts | null {
    const sets = ops.filter((op): op is EqSet => op.kind === 'set');
    if (
        laneOp ||
        sets.length < ops.length ||
        !sets.every(({ value }) => validateSerializedEqField(value))
    ) {
        return null;
    }
    return new Map(
        sets.map((op) => [
            eqKey(op),
            (opening) =>
                toFieldLiteral(op.value)(opening === '"' ? opening : "'"),
        ]),
    );
}

/** The literal that a keyframe's value in one lane, or its position, is. */
export function keyframeLiteral({
    field,
    index,
    lane = 0,
    text,
}: Extract<SerializedKeyframesOp, { kind: 'setLiteral' }>): KeyframeLiteral {
    return {
        key: `${index}:${field}:${lane}`,
        op:
            field === 'value'
                ? { index, kind: field, lane }
                : { index, kind: field, position: text },
        part: 0,
        parts: 1,
    };
}

/** Each number that `op` writes, or null when it does more than write numbers. */
function keyframeNumbers(
    op: SerializedKeyframesOp,
    count: number,
): { literal: KeyframeLiteral; text: string }[] | null {
    if (op.kind === 'setLiteral') {
        return isStrictNumericLiteral(op.text)
            ? [{ literal: keyframeLiteral(op), text: op.text }]
            : null;
    }
    const { op: curve } = op;
    if (
        curve.kind !== 'curve' ||
        !curve.numbers?.length ||
        !validateKeyframeStructuralOp(curve, count)
    ) {
        return null;
    }
    const parts = curve.numbers.length;
    return curve.numbers.map((text, part) => ({
        literal: {
            key: `${curve.index}:curve:${parts}:${part}`,
            op: curve,
            part,
            parts,
        },
        text,
    }));
}

function allKeyframeNumbers({
    expectedCount,
    ops,
}: Extract<SemanticControlIntent, { kind: 'keyframes' }>) {
    const numbers = ops.map((op) => keyframeNumbers(op, expectedCount));
    return numbers.includes(null) ? null : numbers.flatMap((all) => all ?? []);
}

function mixerValue(action: MixerControlAction): number | null {
    switch (action.type) {
        case 'gain':
        case 'pan':
        case 'send':
        case 'video':
            return Number.isFinite(action.value) ? action.value : null;
        default:
            return null;
    }
}

/**
 * The literals that `intent` writes, or null when it changes more of the code
 * than those. A slider's value is written in the unit of its `scale`.
 */
export function literalTexts(
    intent: SemanticControlIntent,
    scale: SliderScale | undefined,
): LiteralTexts | null {
    switch (intent.kind) {
        case 'eq':
            return eqTexts(intent);
        case 'keyframes': {
            const numbers = allKeyframeNumbers(intent);
            return (
                numbers &&
                new Map(
                    numbers.map(({ literal, text }) => [
                        literal.key,
                        () => text,
                    ]),
                )
            );
        }
        case 'mixer': {
            const value = mixerValue(intent.action);
            return value === null
                ? null
                : new Map([[VALUE, () => formatControlValue(value)]]);
        }
        case 'slider':
            return scale && Number.isFinite(intent.value)
                ? new Map([
                      [
                          VALUE,
                          (opening) =>
                              sliderLiteral(
                                  scale.unit,
                                  onScale(intent.value, scale),
                                  opening,
                              ).text,
                      ],
                  ])
                : null;
        default:
            return null;
    }
}

/** `value`, no further than the ends of `scale`. */
export const onScale = (value: number, { max, min }: SliderScale): number =>
    Math.min(max, Math.max(min, value));

/** Whether `edit` leaves one literal in its place. */
function isLiteral({ text }: SourceEdit): boolean {
    const node = expressionOf(text);
    return node !== null && isRewritableLiteral(node);
}

/**
 * Where `source`, which holds what `intent` sets, has the literals it writes.
 * `anchor` is where its call is, and `edits` what writes it in `source` once
 * more, if the code can take it. A value that is not a literal there, as a send
 * at full level is only its bus's name, is left out.
 */
export function literalPlaces(
    source: string,
    intent: SemanticControlIntent,
    anchor: number | undefined,
    edits: readonly SourceEdit[] | undefined,
): LiteralPlaces {
    const spansOf = (
        keys: readonly string[],
        spans: ReadonlyMap<string, SourceSpan>,
    ): LiteralPlaces =>
        new Map(keys.map((key) => [key, spans.get(key) ?? null]));
    if (intent.kind === 'eq' && anchor !== undefined) {
        const literals = intent.ops
            .filter((op): op is EqSet => op.kind === 'set')
            .map(({ field, index }) => ({
                field,
                index,
                key: eqKey({ field, index }),
                target: intent.target,
            }));
        return spansOf(
            literals.map(({ key }) => key),
            eqLiteralSpans(source, anchor, literals),
        );
    }
    if (intent.kind === 'keyframes' && anchor !== undefined) {
        const literals = (allKeyframeNumbers(intent) ?? []).map(
            ({ literal }) => literal,
        );
        return spansOf(
            literals.map(({ key }) => key),
            keyframeLiteralSpans(
                source,
                anchor,
                intent.expectedCount,
                literals,
            ),
        );
    }
    if (intent.kind === 'mixer' || intent.kind === 'slider') {
        if (!edits) {
            return new Map([[VALUE, null]]);
        }
        const [edit] = edits;
        return edits.length === 1 && isLiteral(edit)
            ? new Map([[VALUE, { end: edit.end, start: edit.start }]])
            : new Map();
    }
    return new Map();
}
