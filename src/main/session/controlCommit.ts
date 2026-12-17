/**
 * Host-serialized semantic control commit applier.
 *
 * Live controls never mutate shared text directly from clients during drags.
 * On mouse-up (or click for toggles), the client sends a `SemanticControlIntent`
 * to the Host. The Host resolves each intent strictly one at a time against the
 * current buffer AST, validates every payload value, and verifies that the
 * resulting text introduces zero new syntax errors before committing each
 * minimal per-op replacement inside one atomic Yjs transaction.
 */
import {
    applyEdit,
    booleanLiteral,
    callArguments,
    codeStyleFromPrettier,
    computeEqLaneEdit,
    computeEqSourceEdit,
    computeKeyframesSourceEdit,
    computeSetMainGainEdit,
    computeTrackOptionEdit,
    computeTrackSendEdit,
    computeTrackStateEdit,
    controlKey,
    editScopeConfig,
    elementsOf,
    eqLiteralSpans,
    expressionOf,
    extractControls,
    groupCollapseEdit,
    isIdentifier,
    isTrackStatement,
    keyframeLiteralSpans,
    numberText,
    parseShoreline,
    quoteText,
    signedNumericLiteral,
    splitTrackPrefix,
    stringLiteral,
    walkAst,
    type CodeStyle,
    type EqField,
    type FieldLiteral,
    type KeyframeLiteral,
    type ShorelineNode,
    type SourceEdit,
    type TrackStatement,
} from '@shoreline/lang';
import { EQ_MODULE_TYPE } from '../../shared/dsl/eqPanelTypes';
import { KEYFRAMES_MODULE_TYPE } from '../../shared/dsl/keyframesPanelTypes';
import { resolvePrettierOptions } from '../../shared/dsl/prettierOptions';
import {
    formatHzLiteral,
    voltsToHz,
    voltsToNoteName,
    type SliderUnit,
} from '../../shared/dsl/sliderUnits';
import {
    findModuleCalls,
    findScopeCalls,
    isBusExpression,
} from '../../shared/sessionAst';
import type {
    ControlCommitResult,
    SemanticControlIntent,
    SerializedFieldValue,
} from '../../shared/sessionTypes';

const DEFAULT_STYLE: CodeStyle = codeStyleFromPrettier(
    resolvePrettierOptions(),
);

export interface ComputedControlCommit {
    result: ControlCommitResult;
    /**
     * Individual minimal edits applied sequentially to transform `source` into
     * `nextSource`. Applying each edit separately inside one Yjs transaction
     * avoids deleting and re-inserting untouched text between multiple fields.
     */
    edits?: SourceEdit[];
    /** Resulting buffer text after applying `edits`. */
    nextSource?: string;
}

function sliderLiteralText(
    unit: SliderUnit,
    volts: number,
    openingChar: string,
): string {
    if (unit === 'number') {
        return numberText(volts);
    }
    const body =
        unit === 'hz'
            ? formatHzLiteral(voltsToHz(volts))
            : voltsToNoteName(volts);
    const quote =
        openingChar === '"' || openingChar === '`' ? openingChar : "'";
    return quoteText(body, quote);
}

/** Validate that raw unquoted literal text is strictly a numeric/boolean/null literal. */
function isSafeUnquotedLiteral(text: string): boolean {
    const trimmed = text.trim();
    if (!trimmed) {
        return false;
    }
    const node = expressionOf(trimmed);
    if (!node) {
        return false;
    }
    if (signedNumericLiteral(node) !== null) {
        return true;
    }
    if (booleanLiteral(node) !== null) {
        return true;
    }
    return node.type === 'Literal' && node.value === null;
}

/** Validate a keyframe rewrite entry text (bare number or `[num, num, ...]`). */
function isSafeKeyframeEntryText(text: string): boolean {
    const node = expressionOf(text.trim());
    if (!node) {
        return false;
    }
    if (signedNumericLiteral(node) !== null) {
        return true;
    }
    if (node.type !== 'ArrayExpression') {
        return false;
    }
    return elementsOf(node).every(
        (el) =>
            el !== null &&
            (signedNumericLiteral(el) !== null ||
                (el.type === 'Literal' && el.value === null) ||
                (el.type === 'ArrayExpression' &&
                    elementsOf(el).every(
                        (sub) =>
                            sub !== null && signedNumericLiteral(sub) !== null,
                    ))),
    );
}

function validateSerializedField(val: SerializedFieldValue): boolean {
    if (val.quoted) {
        return !/[\r\n]/.test(val.text) && val.text.length <= 64;
    }
    if (isSafeUnquotedLiteral(val.text)) {
        return true;
    }
    const node = expressionOf(val.text.trim());
    return node !== null && stringLiteral(node) !== null;
}

function toFieldLiteral(val: SerializedFieldValue): FieldLiteral {
    return (quote) => (val.quoted ? quoteText(val.text, quote) : val.text);
}

function keyframesListLength(call: ShorelineNode): number | null {
    const firstArg = callArguments(call)[0];
    if (!firstArg || firstArg.type !== 'ArrayExpression') {
        return null;
    }
    return elementsOf(firstArg).length;
}

/** Collect bus identifiers actually backed by `$bus(...)`, plus `knownBus` when provided. */
function collectBusNames(source: string, knownBus?: string): Set<string> {
    const parsed = parseShoreline(source, { cache: false });
    const buses = new Set<string>();
    if (knownBus) {
        buses.add(knownBus);
    }
    walkAst(parsed.program, (node: ShorelineNode) => {
        if (isTrackStatement(node) && isBusExpression(node.body)) {
            buses.add(node.name.value);
        } else if (
            node.type === 'VariableDeclarator' &&
            isIdentifier(node.id) &&
            isBusExpression(node.init)
        ) {
            buses.add(node.id.name);
        }
    });
    return buses;
}

function findTrackByName(
    source: string,
    trackName: string,
): TrackStatement | undefined {
    const parsed = parseShoreline(source, { cache: false });
    return parsed.program.body.find(
        (stmt): stmt is TrackStatement =>
            isTrackStatement(stmt) && stmt.name.value === trackName,
    );
}

/**
 * Syntax safety guard: ensures the candidate text never introduces new broken
 * statements or syntax errors compared to `before`.
 */
function passesSyntaxGuard(before: string, after: string): boolean {
    const beforeParsed = parseShoreline(before, { cache: false });
    const afterParsed = parseShoreline(after, { cache: false });
    if (afterParsed.broken.length > beforeParsed.broken.length) {
        return false;
    }
    if (!beforeParsed.recovered && afterParsed.recovered) {
        return false;
    }
    return true;
}

function finalizeEdits(
    source: string,
    nextSource: string,
    edits: SourceEdit[],
): ComputedControlCommit {
    const nonEmpty = edits.filter(
        (e) => e.start !== e.end || e.text.length > 0,
    );
    if (source === nextSource || nonEmpty.length === 0) {
        return { result: { applied: false, reason: 'no-change' } };
    }
    if (!passesSyntaxGuard(source, nextSource)) {
        return { result: { applied: false, reason: 'syntax-guard' } };
    }
    return { edits: nonEmpty, nextSource, result: { applied: true } };
}

/**
 * Resolve and compute a single semantic control intent against `source`.
 * Pure and deterministic — never mutates inputs.
 */
export function computeSemanticControlCommit(
    source: string,
    intent: SemanticControlIntent,
    style: CodeStyle = DEFAULT_STYLE,
): ComputedControlCommit {
    switch (intent.kind) {
        case 'slider': {
            if (!Number.isFinite(intent.value)) {
                return { result: { applied: false, reason: 'invalid' } };
            }
            const targetKey = controlKey({
                group: intent.group,
                label: intent.label,
            });
            const slider = extractControls(source).sliders.find(
                (s) => controlKey(s) === targetKey,
            );
            if (!slider || 'incomplete' in slider) {
                return { result: { applied: false, reason: 'missing' } };
            }
            const clamped = Math.min(
                slider.max,
                Math.max(slider.min, intent.value),
            );
            const current = source.slice(
                slider.valueRange.start,
                slider.valueRange.end,
            );
            const text = sliderLiteralText(
                slider.unit,
                clamped,
                current[0] ?? "'",
            );
            const edit: SourceEdit = { ...slider.valueRange, text };
            return finalizeEdits(source, applyEdit(source, edit), [edit]);
        }

        case 'button': {
            const targetKey = controlKey({
                group: intent.group,
                label: intent.label,
            });
            const button = extractControls(source).buttons.find(
                (b) => controlKey(b) === targetKey,
            );
            if (
                !button ||
                'incomplete' in button ||
                button.mode !== 'toggle' ||
                !button.stateRange
            ) {
                return { result: { applied: false, reason: 'missing' } };
            }
            const edit: SourceEdit = {
                ...button.stateRange,
                text: String(Boolean(intent.pressed)),
            };
            return finalizeEdits(source, applyEdit(source, edit), [edit]);
        }

        case 'groupCollapse': {
            const targetKey = controlKey({
                group: intent.group,
                label: intent.label,
            });
            const group = extractControls(source).groups.find(
                (g) => controlKey(g) === targetKey,
            );
            if (!group) {
                return { result: { applied: false, reason: 'missing' } };
            }
            const edit = groupCollapseEdit(
                source,
                group.callStart,
                Boolean(intent.collapsed),
                style,
            );
            if (!edit) {
                return { result: { applied: false, reason: 'no-change' } };
            }
            return finalizeEdits(source, applyEdit(source, edit), [edit]);
        }

        case 'mixer': {
            if (intent.main && intent.action.type === 'gain') {
                if (
                    intent.action.value === null ||
                    !Number.isFinite(intent.action.value)
                ) {
                    return { result: { applied: false, reason: 'invalid' } };
                }
                const edit = computeSetMainGainEdit(
                    source,
                    intent.action.value,
                );
                if (!edit) {
                    return { result: { applied: false, reason: 'missing' } };
                }
                return finalizeEdits(source, applyEdit(source, edit), [edit]);
            }
            const track = findTrackByName(source, intent.trackKey);
            if (!track) {
                return { result: { applied: false, reason: 'missing' } };
            }
            const anchor = track.label.start;
            let edit: SourceEdit | null = null;
            switch (intent.action.type) {
                case 'state': {
                    // Merge only the toggled flag against current label prefix so
                    // concurrent mute + solo toggles compose cleanly.
                    const [, currentState] = splitTrackPrefix(track.label.raw);
                    const nextState = {
                        ...currentState,
                        [intent.action.prop]: Boolean(intent.action.value),
                    };
                    edit = computeTrackStateEdit(
                        source,
                        anchor,
                        intent.trackKey,
                        nextState,
                    );
                    break;
                }
                case 'gain': {
                    if (
                        intent.action.value !== null &&
                        !Number.isFinite(intent.action.value)
                    ) {
                        return {
                            result: { applied: false, reason: 'invalid' },
                        };
                    }
                    edit = computeTrackOptionEdit(
                        source,
                        anchor,
                        intent.trackKey,
                        'gain',
                        intent.action.value,
                        intent.action.fromTrack === true,
                        style,
                    );
                    break;
                }
                case 'pan': {
                    if (
                        intent.action.value !== null &&
                        !Number.isFinite(intent.action.value)
                    ) {
                        return {
                            result: { applied: false, reason: 'invalid' },
                        };
                    }
                    edit = computeTrackOptionEdit(
                        source,
                        anchor,
                        intent.trackKey,
                        'pan',
                        intent.action.value,
                        intent.action.fromTrack === true,
                        style,
                    );
                    break;
                }
                case 'send': {
                    if (!Number.isFinite(intent.action.value)) {
                        return {
                            result: { applied: false, reason: 'invalid' },
                        };
                    }
                    edit = computeTrackSendEdit(
                        source,
                        anchor,
                        intent.trackKey,
                        intent.action.target,
                        intent.action.value,
                        intent.action.fromTrack === true,
                        collectBusNames(source, intent.action.target),
                        style,
                    );
                    break;
                }
                case 'removeSend':
                    edit = computeTrackSendEdit(
                        source,
                        anchor,
                        intent.trackKey,
                        intent.action.target,
                        null,
                        intent.action.fromTrack === true,
                        collectBusNames(source, intent.action.target),
                        style,
                    );
                    break;
            }
            if (!edit) {
                return { result: { applied: false, reason: 'no-change' } };
            }
            return finalizeEdits(source, applyEdit(source, edit), [edit]);
        }

        case 'eq': {
            let current = source;
            const edits: SourceEdit[] = [];

            if (intent.laneOp) {
                const found = findModuleCalls(current, EQ_MODULE_TYPE)[
                    intent.callIndex
                ];
                if (!found) {
                    return { result: { applied: false, reason: 'missing' } };
                }
                const res = computeEqLaneEdit(
                    current,
                    found.anchor,
                    intent.laneOp.listCount,
                    intent.laneOp.op,
                    style,
                );
                if (!res.ok) {
                    return { result: { applied: false, reason: 'stale' } };
                }
                if (res.edit) {
                    edits.push(res.edit);
                    current = applyEdit(current, res.edit);
                }
                return finalizeEdits(source, current, edits);
            }

            let target = { ...intent.target };
            for (const op of intent.ops) {
                const found = findModuleCalls(current, EQ_MODULE_TYPE)[
                    intent.callIndex
                ];
                if (!found) {
                    return { result: { applied: false, reason: 'missing' } };
                }
                const { anchor } = found;
                if (op.kind === 'set') {
                    if (!validateSerializedField(op.value)) {
                        return {
                            result: { applied: false, reason: 'invalid' },
                        };
                    }
                    const key = `${op.index}:${op.field}`;
                    const spans = eqLiteralSpans(current, anchor, [
                        {
                            field: op.field,
                            index: op.index,
                            key,
                            target,
                        },
                    ]);
                    const span = spans.get(key);
                    if (span) {
                        const existing = current.slice(span.start, span.end);
                        const opening = existing[0];
                        const q =
                            opening === "'" ||
                            opening === '"' ||
                            opening === '`'
                                ? opening
                                : style.quote;
                        const text = op.value.quoted
                            ? quoteText(op.value.text, q)
                            : op.value.text;
                        if (text !== existing) {
                            const edit: SourceEdit = { ...span, text };
                            edits.push(edit);
                            current = applyEdit(current, edit);
                        }
                    } else {
                        const res = computeEqSourceEdit(
                            current,
                            anchor,
                            target,
                            {
                                field: op.field,
                                index: op.index,
                                kind: 'set',
                                text: toFieldLiteral(op.value),
                            },
                            style,
                        );
                        if (!res.ok) {
                            return {
                                result: { applied: false, reason: 'stale' },
                            };
                        }
                        if (res.edit) {
                            edits.push(res.edit);
                            current = applyEdit(current, res.edit);
                        }
                    }
                } else if (op.kind === 'add') {
                    const fields: Partial<Record<EqField, FieldLiteral>> = {};
                    for (const [k, v] of Object.entries(op.fields)) {
                        if (v) {
                            if (!validateSerializedField(v)) {
                                return {
                                    result: {
                                        applied: false,
                                        reason: 'invalid',
                                    },
                                };
                            }
                            fields[k as EqField] = toFieldLiteral(v);
                        }
                    }
                    const res = computeEqSourceEdit(
                        current,
                        anchor,
                        target,
                        { fields, kind: 'add' },
                        style,
                    );
                    if (!res.ok) {
                        return { result: { applied: false, reason: 'stale' } };
                    }
                    if (res.edit) {
                        edits.push(res.edit);
                        current = applyEdit(current, res.edit);
                        target = { ...target, count: target.count + 1 };
                    }
                } else if (op.kind === 'remove') {
                    const res = computeEqSourceEdit(
                        current,
                        anchor,
                        target,
                        { index: op.index, kind: 'remove' },
                        style,
                    );
                    if (!res.ok) {
                        return { result: { applied: false, reason: 'stale' } };
                    }
                    if (res.edit) {
                        edits.push(res.edit);
                        current = applyEdit(current, res.edit);
                        target = {
                            ...target,
                            count: Math.max(0, target.count - 1),
                        };
                    }
                }
            }
            return finalizeEdits(source, current, edits);
        }

        case 'keyframes': {
            let current = source;
            let expectedCount = intent.expectedCount;
            const edits: SourceEdit[] = [];

            for (const item of intent.ops) {
                const found = findModuleCalls(current, KEYFRAMES_MODULE_TYPE)[
                    intent.callIndex
                ];
                if (!found) {
                    return { result: { applied: false, reason: 'missing' } };
                }
                const { anchor, call } = found;
                const actualCount = keyframesListLength(call);
                if (actualCount === null || actualCount !== expectedCount) {
                    return { result: { applied: false, reason: 'stale' } };
                }
                if (item.kind === 'setLiteral') {
                    if (!isSafeUnquotedLiteral(item.text)) {
                        return {
                            result: { applied: false, reason: 'invalid' },
                        };
                    }
                    const literal: KeyframeLiteral =
                        item.field === 'value'
                            ? {
                                  key: 'k',
                                  op: {
                                      index: item.index,
                                      kind: 'value',
                                      lane: item.lane ?? 0,
                                  },
                                  part: 0,
                                  parts: 1,
                              }
                            : {
                                  key: 'k',
                                  op: {
                                      index: item.index,
                                      kind: 'position',
                                      position: item.text,
                                  },
                                  part: 0,
                                  parts: 1,
                              };
                    const spans = keyframeLiteralSpans(
                        current,
                        anchor,
                        expectedCount,
                        [literal],
                    );
                    const span = spans.get('k');
                    if (span) {
                        const existing = current.slice(span.start, span.end);
                        if (existing !== item.text) {
                            const edit: SourceEdit = {
                                ...span,
                                text: item.text,
                            };
                            edits.push(edit);
                            current = applyEdit(current, edit);
                        }
                    } else if (item.field === 'position') {
                        const res = computeKeyframesSourceEdit(
                            current,
                            anchor,
                            expectedCount,
                            {
                                index: item.index,
                                kind: 'position',
                                position: item.text,
                            },
                            style,
                        );
                        if (!res.ok) {
                            return {
                                result: { applied: false, reason: 'stale' },
                            };
                        }
                        if (res.edit) {
                            edits.push(res.edit);
                            current = applyEdit(current, res.edit);
                        }
                    }
                } else {
                    const op = item.op;
                    if (
                        op.kind === 'add' &&
                        (!isSafeUnquotedLiteral(op.value) ||
                            (op.position !== null &&
                                !isSafeUnquotedLiteral(op.position)))
                    ) {
                        return {
                            result: { applied: false, reason: 'invalid' },
                        };
                    }
                    if (
                        op.kind === 'curve' &&
                        op.numbers !== null &&
                        !op.numbers.every(isSafeUnquotedLiteral)
                    ) {
                        return {
                            result: { applied: false, reason: 'invalid' },
                        };
                    }
                    if (op.kind === 'rewrite') {
                        for (const entry of op.entries) {
                            if (entry.keep !== undefined) {
                                if (
                                    entry.keep < 0 ||
                                    entry.keep >= expectedCount ||
                                    !isSafeUnquotedLiteral(entry.position)
                                ) {
                                    return {
                                        result: {
                                            applied: false,
                                            reason: 'stale',
                                        },
                                    };
                                }
                            } else if (!isSafeKeyframeEntryText(entry.text)) {
                                return {
                                    result: {
                                        applied: false,
                                        reason: 'invalid',
                                    },
                                };
                            }
                        }
                    }
                    const res = computeKeyframesSourceEdit(
                        current,
                        anchor,
                        expectedCount,
                        op,
                        style,
                    );
                    if (!res.ok) {
                        return { result: { applied: false, reason: 'stale' } };
                    }
                    if (res.edit) {
                        edits.push(res.edit);
                        current = applyEdit(current, res.edit);
                        if (op.kind === 'add') {
                            expectedCount++;
                        } else if (op.kind === 'remove') {
                            expectedCount = Math.max(0, expectedCount - 1);
                        } else if (op.kind === 'rewrite') {
                            expectedCount = op.entries.length;
                        }
                    }
                }
            }
            return finalizeEdits(source, current, edits);
        }

        case 'scope': {
            const found = findScopeCalls(source)[intent.scopeIndex];
            if (!found) {
                return { result: { applied: false, reason: 'missing' } };
            }
            const edit = editScopeConfig(
                source,
                found.anchor,
                intent.patch,
                style,
            );
            if (!edit) {
                return { result: { applied: false, reason: 'no-change' } };
            }
            return finalizeEdits(source, applyEdit(source, edit), [edit]);
        }
    }
}
