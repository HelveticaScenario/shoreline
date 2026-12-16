/**
 * Host-serialized semantic control commit applier.
 *
 * Live controls never mutate shared text directly from clients during drags.
 * On mouse-up (or click for toggles), the client sends a `SemanticControlIntent`
 * to the Host. The Host resolves each intent strictly one at a time against the
 * current buffer AST and verifies that the resulting text introduces zero new
 * syntax errors before committing the minimal replacement as one atomic Yjs
 * transaction.
 */
import {
    applyEdit,
    callArguments,
    codeStyleFromPrettier,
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
    extractControls,
    groupCollapseEdit,
    isIdentifier,
    isTrackStatement,
    keyframeLiteralSpans,
    numberText,
    parseShoreline,
    quoteText,
    walkAst,
    type CodeStyle,
    type EqField,
    type FieldLiteral,
    type KeyframeLiteral,
    type ShorelineNode,
    type SourceEdit,
    type TrackStatement,
} from '@shoreline/lang';
import { calledName } from '../../lang/runTable/callAnchor';
import { EQ_MODULE_TYPE } from '../../shared/dsl/eqPanelTypes';
import { KEYFRAMES_MODULE_TYPE } from '../../shared/dsl/keyframesPanelTypes';
import { resolvePrettierOptions } from '../../shared/dsl/prettierOptions';
import {
    formatHzLiteral,
    voltsToHz,
    voltsToNoteName,
    type SliderUnit,
} from '../../shared/dsl/sliderUnits';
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
    /** Minimal replacement in `source`, present iff `result.applied` is true. */
    edit?: SourceEdit;
    /** Resulting buffer text after applying `edit`. */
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

function toFieldLiteral(val: SerializedFieldValue): FieldLiteral {
    return (quote) => (val.quoted ? quoteText(val.text, quote) : val.text);
}

/** Collect all call nodes for a DSL module (either `$name(...)` or `.name(...)`). */
function findModuleCalls(
    source: string,
    globalName: string,
): Array<{ call: ShorelineNode; anchor: number }> {
    const methodName = globalName.startsWith('$')
        ? globalName.slice(1)
        : globalName;
    const parsed = parseShoreline(source, { cache: false });
    const calls: Array<{ call: ShorelineNode; anchor: number }> = [];
    walkAst(parsed.program, (node) => {
        if (node.type !== 'CallExpression' || node.optional) {
            return;
        }
        if (isIdentifier(node.callee) && node.callee.name === globalName) {
            calls.push({ anchor: node.callee.start, call: node });
        } else if (
            node.callee.type === 'MemberExpression' &&
            !node.callee.computed
        ) {
            const called = calledName(node);
            if (called && called.name === methodName) {
                calls.push({ anchor: called.start, call: node });
            }
        }
    });
    calls.sort((a, b) => a.anchor - b.anchor);
    return calls;
}

function keyframesListLength(call: ShorelineNode): number | null {
    const firstArg = callArguments(call)[0];
    if (!firstArg || firstArg.type !== 'ArrayExpression') {
        return null;
    }
    return elementsOf(firstArg).length;
}

/** Collect all `.scope(...)` method name start offsets in source order. */
function findScopeCallOffsets(source: string): number[] {
    const parsed = parseShoreline(source, { cache: false });
    const offsets: number[] = [];
    walkAst(parsed.program, (node) => {
        if (
            node.type === 'CallExpression' &&
            node.callee.type === 'MemberExpression' &&
            !node.callee.computed
        ) {
            const called = calledName(node);
            if (called && called.name === 'scope') {
                offsets.push(called.start);
            }
        }
    });
    offsets.sort((a, b) => a - b);
    return offsets;
}

/** Collect bus identifiers declared in the patch, plus `knownBus` when provided. */
function collectBusNames(source: string, knownBus?: string): Set<string> {
    const parsed = parseShoreline(source, { cache: false });
    const buses = new Set<string>();
    if (knownBus) {
        buses.add(knownBus);
    }
    walkAst(parsed.program, (node: ShorelineNode) => {
        if (isTrackStatement(node)) {
            buses.add(node.name.value);
        } else if (
            node.type === 'VariableDeclarator' &&
            isIdentifier(node.id) &&
            node.init?.type === 'CallExpression' &&
            isIdentifier(node.init.callee) &&
            node.init.callee.name === '$bus'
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

/** Compute a minimal single-span edit from `before` to `after`. */
function minimalSpanEdit(before: string, after: string): SourceEdit | null {
    if (before === after) {
        return null;
    }
    let start = 0;
    const minLen = Math.min(before.length, after.length);
    while (
        start < minLen &&
        before.charCodeAt(start) === after.charCodeAt(start)
    ) {
        start++;
    }
    let endBefore = before.length;
    let endAfter = after.length;
    while (
        endBefore > start &&
        endAfter > start &&
        before.charCodeAt(endBefore - 1) === after.charCodeAt(endAfter - 1)
    ) {
        endBefore--;
        endAfter--;
    }
    return {
        end: endBefore,
        start,
        text: after.slice(start, endAfter),
    };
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

function finalizeEdit(
    source: string,
    nextSource: string,
): ComputedControlCommit {
    const edit = minimalSpanEdit(source, nextSource);
    if (!edit) {
        return { result: { applied: false, reason: 'no-change' } };
    }
    if (!passesSyntaxGuard(source, nextSource)) {
        return { result: { applied: false, reason: 'syntax-guard' } };
    }
    return { edit, nextSource, result: { applied: true } };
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
            const current = source.slice(
                slider.valueRange.start,
                slider.valueRange.end,
            );
            const text = sliderLiteralText(
                slider.unit,
                intent.value,
                current[0] ?? "'",
            );
            const next = applyEdit(source, { ...slider.valueRange, text });
            return finalizeEdit(source, next);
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
            const next = applyEdit(source, {
                ...button.stateRange,
                text: String(intent.pressed),
            });
            return finalizeEdit(source, next);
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
                intent.collapsed,
                style,
            );
            if (!edit) {
                return { result: { applied: false, reason: 'no-change' } };
            }
            return finalizeEdit(source, applyEdit(source, edit));
        }

        case 'mixer': {
            if (intent.main && intent.action.type === 'gain') {
                const edit = computeSetMainGainEdit(
                    source,
                    intent.action.value,
                );
                if (!edit) {
                    return { result: { applied: false, reason: 'missing' } };
                }
                return finalizeEdit(source, applyEdit(source, edit));
            }
            const track = findTrackByName(source, intent.trackKey);
            if (!track) {
                return { result: { applied: false, reason: 'missing' } };
            }
            const anchor = track.label.start;
            let edit: SourceEdit | null = null;
            switch (intent.action.type) {
                case 'state':
                    edit = computeTrackStateEdit(
                        source,
                        anchor,
                        intent.trackKey,
                        intent.action.state,
                    );
                    break;
                case 'gain':
                    edit = computeTrackOptionEdit(
                        source,
                        anchor,
                        intent.trackKey,
                        'gain',
                        intent.action.value,
                        false,
                        style,
                    );
                    break;
                case 'pan':
                    edit = computeTrackOptionEdit(
                        source,
                        anchor,
                        intent.trackKey,
                        'pan',
                        intent.action.value,
                        false,
                        style,
                    );
                    break;
                case 'send':
                    edit = computeTrackSendEdit(
                        source,
                        anchor,
                        intent.trackKey,
                        intent.action.target,
                        intent.action.value,
                        false,
                        collectBusNames(source, intent.action.target),
                        style,
                    );
                    break;
                case 'removeSend':
                    edit = computeTrackSendEdit(
                        source,
                        anchor,
                        intent.trackKey,
                        intent.action.target,
                        null,
                        false,
                        collectBusNames(source, intent.action.target),
                        style,
                    );
                    break;
            }
            if (!edit) {
                return { result: { applied: false, reason: 'no-change' } };
            }
            return finalizeEdit(source, applyEdit(source, edit));
        }

        case 'eq': {
            let current = source;
            for (const op of intent.ops) {
                const found = findModuleCalls(current, EQ_MODULE_TYPE)[
                    intent.callIndex
                ];
                if (!found) {
                    return { result: { applied: false, reason: 'missing' } };
                }
                const { anchor } = found;
                if (op.kind === 'set') {
                    const key = `${op.index}:${op.field}`;
                    const spans = eqLiteralSpans(current, anchor, [
                        {
                            field: op.field,
                            index: op.index,
                            key,
                            target: intent.target,
                        },
                    ]);
                    const span = spans.get(key);
                    if (span) {
                        const existing = current.slice(span.start, span.end);
                        const opening = existing[0];
                        const q =
                            opening === '"' || opening === '`'
                                ? opening
                                : style.quote;
                        const text = op.value.quoted
                            ? quoteText(op.value.text, q)
                            : op.value.text;
                        current = applyEdit(current, { ...span, text });
                    } else {
                        const res = computeEqSourceEdit(
                            current,
                            anchor,
                            intent.target,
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
                            current = applyEdit(current, res.edit);
                        }
                    }
                } else if (op.kind === 'add') {
                    const fields: Partial<Record<EqField, FieldLiteral>> = {};
                    for (const [k, v] of Object.entries(op.fields)) {
                        if (v) {
                            fields[k as EqField] = toFieldLiteral(v);
                        }
                    }
                    const res = computeEqSourceEdit(
                        current,
                        anchor,
                        intent.target,
                        { fields, kind: 'add' },
                        style,
                    );
                    if (!res.ok) {
                        return { result: { applied: false, reason: 'stale' } };
                    }
                    if (res.edit) {
                        current = applyEdit(current, res.edit);
                    }
                } else if (op.kind === 'remove') {
                    const res = computeEqSourceEdit(
                        current,
                        anchor,
                        intent.target,
                        { index: op.index, kind: 'remove' },
                        style,
                    );
                    if (!res.ok) {
                        return { result: { applied: false, reason: 'stale' } };
                    }
                    if (res.edit) {
                        current = applyEdit(current, res.edit);
                    }
                }
            }
            return finalizeEdit(source, current);
        }

        case 'keyframes': {
            let current = source;
            for (const item of intent.ops) {
                const found = findModuleCalls(current, KEYFRAMES_MODULE_TYPE)[
                    intent.callIndex
                ];
                if (!found) {
                    return { result: { applied: false, reason: 'missing' } };
                }
                const { anchor, call } = found;
                const count = keyframesListLength(call);
                if (count === null) {
                    return { result: { applied: false, reason: 'stale' } };
                }
                if (item.kind === 'setLiteral') {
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
                            : item.field === 'position'
                              ? {
                                    key: 'k',
                                    op: {
                                        index: item.index,
                                        kind: 'position',
                                        position: item.text,
                                    },
                                    part: 0,
                                    parts: 1,
                                }
                              : {
                                    key: 'k',
                                    op: {
                                        index: item.index,
                                        kind: 'curve',
                                        numbers: [item.text],
                                    },
                                    part: item.part ?? 0,
                                    parts: item.parts ?? 1,
                                };
                    const spans = keyframeLiteralSpans(current, anchor, count, [
                        literal,
                    ]);
                    const span = spans.get('k');
                    if (span) {
                        current = applyEdit(current, {
                            ...span,
                            text: item.text,
                        });
                    } else if (item.field === 'position') {
                        const res = computeKeyframesSourceEdit(
                            current,
                            anchor,
                            count,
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
                            current = applyEdit(current, res.edit);
                        }
                    }
                } else {
                    const res = computeKeyframesSourceEdit(
                        current,
                        anchor,
                        count,
                        item.op,
                        style,
                    );
                    if (!res.ok) {
                        return { result: { applied: false, reason: 'stale' } };
                    }
                    if (res.edit) {
                        current = applyEdit(current, res.edit);
                    }
                }
            }
            return finalizeEdit(source, current);
        }

        case 'scope': {
            const anchors = findScopeCallOffsets(source);
            const anchor = anchors[intent.scopeIndex];
            if (anchor === undefined) {
                return { result: { applied: false, reason: 'missing' } };
            }
            const edit = editScopeConfig(source, anchor, intent.patch, style);
            if (!edit) {
                return { result: { applied: false, reason: 'no-change' } };
            }
            return finalizeEdit(source, applyEdit(source, edit));
        }
    }
}
