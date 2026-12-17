import {
    applyEdit,
    computeEqLaneEdit,
    computeEqSourceEdit,
    computeKeyframesSourceEdit,
    editScopeConfig,
    eqLiteralSpans,
    keyframeLiteralSpans,
    type CodeStyle,
    type EqField,
    type FieldLiteral,
    type KeyframeLiteral,
    type PatchDialect,
    type SourceEdit,
} from '@shoreline/lang';
import type { SemanticControlIntent } from '../../shared/sessionTypes';
import {
    EQ_FIELDS,
    failCommit,
    finalizeEdits,
    isStrictNumericLiteral,
    isValidScopePatch,
    toFieldLiteral,
    validateKeyframeStructuralOp,
    validateSerializedEqField,
    type ComputedControlCommit,
} from './controlCommitValidation';

export function commitEq(
    source: string,
    intent: Extract<SemanticControlIntent, { kind: 'eq' }>,
    anchor: number | undefined,
    style: CodeStyle,
    dialect: PatchDialect,
): ComputedControlCommit {
    if (anchor === undefined || !Number.isInteger(anchor) || anchor < 0) {
        return failCommit('missing');
    }
    if (intent.laneOp) {
        const res = computeEqLaneEdit(
            source,
            anchor,
            intent.laneOp.listCount,
            intent.laneOp.op,
            style,
            dialect,
        );
        if (!res.ok) {
            return failCommit('stale');
        }
        if (!res.edit) {
            return failCommit('no-change');
        }
        return finalizeEdits(
            source,
            applyEdit(source, res.edit),
            [res.edit],
            dialect,
        );
    }

    let current = source;
    const edits: SourceEdit[] = [];
    for (const op of intent.ops) {
        if (op.kind === 'set') {
            if (
                !Number.isInteger(op.index) ||
                op.index < 0 ||
                !EQ_FIELDS.has(op.field) ||
                !validateSerializedEqField(op.value)
            ) {
                return failCommit('invalid');
            }
            const spans = eqLiteralSpans(
                current,
                anchor,
                [
                    {
                        field: op.field,
                        index: op.index,
                        key: `${op.index}:${op.field}`,
                        target: intent.target,
                    },
                ],
                dialect,
            );
            const span = spans.get(`${op.index}:${op.field}`);
            if (span) {
                const quote = current[span.start] === '"' ? '"' : "'";
                const text = toFieldLiteral(op.value)(quote);
                const edit: SourceEdit = {
                    end: span.end,
                    start: span.start,
                    text,
                };
                current = applyEdit(current, edit);
                edits.push(edit);
                continue;
            }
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
                dialect,
            );
            if (!res.ok) {
                if (res.reason === 'skipped') {
                    continue;
                }
                return failCommit('stale');
            }
            if (res.edit) {
                current = applyEdit(current, res.edit);
                edits.push(res.edit);
            }
        } else if (op.kind === 'add') {
            const fields: Partial<Record<EqField, FieldLiteral>> = {};
            for (const [k, v] of Object.entries(op.fields)) {
                if (!EQ_FIELDS.has(k)) {
                    return failCommit('invalid');
                }
                if (v) {
                    if (!validateSerializedEqField(v)) {
                        return failCommit('invalid');
                    }
                    fields[k as EqField] = toFieldLiteral(v);
                }
            }
            const res = computeEqSourceEdit(
                current,
                anchor,
                intent.target,
                { fields, kind: 'add' },
                style,
                dialect,
            );
            if (!res.ok) {
                return failCommit('stale');
            }
            if (res.edit) {
                current = applyEdit(current, res.edit);
                edits.push(res.edit);
            }
        } else if (op.kind === 'remove') {
            if (!Number.isInteger(op.index) || op.index < 0) {
                return failCommit('invalid');
            }
            const res = computeEqSourceEdit(
                current,
                anchor,
                intent.target,
                { index: op.index, kind: 'remove' },
                style,
                dialect,
            );
            if (!res.ok) {
                return failCommit('stale');
            }
            if (res.edit) {
                current = applyEdit(current, res.edit);
                edits.push(res.edit);
            }
        } else {
            return failCommit('invalid');
        }
    }
    return finalizeEdits(source, current, edits, dialect);
}

export function commitKeyframes(
    source: string,
    intent: Extract<SemanticControlIntent, { kind: 'keyframes' }>,
    anchor: number | undefined,
    style: CodeStyle,
    dialect: PatchDialect,
): ComputedControlCommit {
    if (anchor === undefined || !Number.isInteger(anchor) || anchor < 0) {
        return failCommit('missing');
    }
    if (!Number.isInteger(intent.expectedCount) || intent.expectedCount < 0) {
        return failCommit('invalid');
    }
    let current = source;
    const edits: SourceEdit[] = [];
    for (const op of intent.ops) {
        if (op.kind === 'setLiteral') {
            if (!isStrictNumericLiteral(op.text)) {
                return failCommit('invalid');
            }
            const litReq: KeyframeLiteral & { key: string } =
                op.field === 'value'
                    ? {
                          key: `${op.index}:value:${op.lane ?? 0}`,
                          op: {
                              index: op.index,
                              kind: 'value',
                              lane: op.lane ?? 0,
                          },
                          part: 0,
                          parts: 1,
                      }
                    : {
                          key: `${op.index}:position`,
                          op: {
                              index: op.index,
                              kind: 'position',
                              position: op.text,
                          },
                          part: 0,
                          parts: 1,
                      };
            const spans = keyframeLiteralSpans(
                current,
                anchor,
                intent.expectedCount,
                [litReq],
                dialect,
            );
            const span = spans.get(litReq.key);
            if (span) {
                const edit: SourceEdit = {
                    end: span.end,
                    start: span.start,
                    text: op.text,
                };
                current = applyEdit(current, edit);
                edits.push(edit);
                continue;
            }
            if (op.field === 'position') {
                const res = computeKeyframesSourceEdit(
                    current,
                    anchor,
                    intent.expectedCount,
                    {
                        index: op.index,
                        kind: 'position',
                        position: op.text,
                    },
                    style,
                    dialect,
                );
                if (!res.ok) {
                    if (res.reason === 'skipped') {
                        continue;
                    }
                    return failCommit('stale');
                }
                if (res.edit) {
                    current = applyEdit(current, res.edit);
                    edits.push(res.edit);
                }
            } else {
                const probe = computeKeyframesSourceEdit(
                    current,
                    anchor,
                    intent.expectedCount,
                    { index: op.index, kind: 'curve', numbers: null },
                    style,
                    dialect,
                );
                if (!probe.ok && probe.reason !== 'skipped') {
                    return failCommit('stale');
                }
            }
        } else {
            if (!validateKeyframeStructuralOp(op.op, intent.expectedCount)) {
                return failCommit('invalid');
            }
            const res = computeKeyframesSourceEdit(
                current,
                anchor,
                intent.expectedCount,
                op.op,
                style,
                dialect,
            );
            if (!res.ok) {
                if (res.reason === 'skipped') {
                    continue;
                }
                return failCommit('stale');
            }
            if (res.edit) {
                current = applyEdit(current, res.edit);
                edits.push(res.edit);
            }
        }
    }
    return finalizeEdits(source, current, edits, dialect);
}

export function commitScope(
    source: string,
    intent: Extract<SemanticControlIntent, { kind: 'scope' }>,
    anchor: number | undefined,
    style: CodeStyle,
    dialect: PatchDialect,
): ComputedControlCommit {
    if (anchor === undefined || !Number.isInteger(anchor) || anchor < 0) {
        return failCommit('missing');
    }
    if (!isValidScopePatch(intent.patch)) {
        return failCommit('invalid');
    }
    const edit = editScopeConfig(source, anchor, intent.patch, style, dialect);
    if (!edit) {
        return failCommit('no-change');
    }
    return finalizeEdits(source, applyEdit(source, edit), [edit], dialect);
}
