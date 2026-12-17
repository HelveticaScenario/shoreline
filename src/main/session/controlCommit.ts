/**
 * Host-serialized semantic control commit applier.
 *
 * Live controls never mutate shared text directly from clients during drags.
 * On mouse-up (or click for toggles), the client sends a `SemanticControlIntent`
 * to the Host. The Host resolves each intent strictly one at a time against the
 * current buffer AST (using Yjs RelativePositions for call-site intents),
 * validates every payload value, and verifies zero new syntax/diagnostic errors
 * before committing each minimal per-op replacement inside one Yjs transaction.
 */
import {
    applyEdit,
    booleanLiteral,
    buildScopes,
    codeStyleFromPrettier,
    computeEqLaneEdit,
    computeEqSourceEdit,
    computeKeyframesSourceEdit,
    computeSetMainGainEdit,
    computeTrackOptionEdit,
    computeTrackSendEdit,
    computeTrackStateEdit,
    controlKey,
    dialectForPath,
    editScopeConfig,
    elementsOf,
    eqLiteralSpans,
    expressionOf,
    extractControls,
    firstNewError,
    groupCollapseEdit,
    isIdentifier,
    isTrackStatement,
    keyframeLiteralSpans,
    parseShoreline,
    quoteText,
    signedNumericLiteral,
    splitTrackPrefix,
    stringLiteral,
    trackMixerOf,
    type CodeStyle,
    type EqField,
    type FieldLiteral,
    type KeyframeLiteral,
    type ScopeConfigPatch,
    type ShorelineDiagnostic,
    type PatchDialect,
    type SourceEdit,
    type TrackStatement,
} from '@shoreline/lang';
import { resolvePrettierOptions } from '../../shared/dsl/prettierOptions';
import { sliderLiteral } from '../../shared/dsl/sliderLiteral';
import type {
    ControlCommitResult,
    SemanticControlIntent,
    SerializedFieldValue,
} from '../../shared/sessionTypes';

const DEFAULT_STYLE: CodeStyle = codeStyleFromPrettier(
    resolvePrettierOptions(),
);

const EQ_FIELDS: ReadonlySet<string> = new Set<EqField>([
    'type',
    'freq',
    'gain',
    'q',
]);

const VALID_SCOPE_TIMEBASES = new Set(['beat', 'bar']);

export interface ComputedControlCommit {
    result: ControlCommitResult;
    /** Individual minimal edits applied sequentially in one Yjs transaction. */
    edits?: SourceEdit[];
    /** Resulting buffer text after applying `edits`. */
    nextSource?: string;
}

/** Reject raw literal strings containing line breaks or JS comment tokens. */
function hasCommentOrNewline(text: string): boolean {
    return (
        /[\r\n\u2028\u2029]/.test(text) ||
        text.includes('//') ||
        text.includes('/*')
    );
}

/** Validate strictly numeric literal text (no booleans, null, expressions, or comments). */
function isStrictNumericLiteral(text: string): boolean {
    if (typeof text !== 'string' || hasCommentOrNewline(text)) {
        return false;
    }
    const trimmed = text.trim();
    if (!trimmed || trimmed !== text || trimmed.length > 64) {
        return false;
    }
    const node = expressionOf(trimmed);
    return node !== null && signedNumericLiteral(node) !== null;
}

/** Validate a JS identifier name (for mixer bus targets). */
function isIdentifierText(text: string): boolean {
    if (
        typeof text !== 'string' ||
        !text ||
        text.length > 128 ||
        hasCommentOrNewline(text)
    ) {
        return false;
    }
    const node = expressionOf(text);
    return node !== null && isIdentifier(node) && node.name === text;
}

/** Validate raw unquoted EQ literal text (number, boolean, null, or quoted string). */
function validateSerializedEqField(val: SerializedFieldValue): boolean {
    if (!val || typeof val.text !== 'string') {
        return false;
    }
    if (val.quoted) {
        return !/[\r\n\u2028\u2029]/.test(val.text) && val.text.length <= 64;
    }
    if (hasCommentOrNewline(val.text)) {
        return false;
    }
    const trimmed = val.text.trim();
    if (!trimmed || trimmed !== val.text || trimmed.length > 64) {
        return false;
    }
    const node = expressionOf(trimmed);
    if (!node) {
        return false;
    }
    return (
        signedNumericLiteral(node) !== null ||
        booleanLiteral(node) !== null ||
        stringLiteral(node) !== null ||
        (node.type === 'Literal' && node.value === null)
    );
}

/** Validate a keyframe rewrite entry text (bare number or `[num, num, ...]`). */
function isSafeKeyframeEntryText(text: string): boolean {
    if (
        typeof text !== 'string' ||
        hasCommentOrNewline(text) ||
        text.length > 256
    ) {
        return false;
    }
    const trimmed = text.trim();
    if (!trimmed || trimmed !== text) {
        return false;
    }
    const node = expressionOf(trimmed);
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

function isValidScopePatch(patch: ScopeConfigPatch): boolean {
    if (
        patch.height !== undefined &&
        patch.height !== null &&
        !(
            Number.isFinite(patch.height) &&
            patch.height >= 20 &&
            patch.height <= 2000
        )
    ) {
        return false;
    }
    if (patch.range !== undefined && patch.range !== null) {
        if (
            !Array.isArray(patch.range) ||
            patch.range.length !== 2 ||
            !Number.isFinite(patch.range[0]) ||
            !Number.isFinite(patch.range[1])
        ) {
            return false;
        }
    }
    if (
        patch.timebase !== undefined &&
        patch.timebase !== null &&
        !(
            typeof patch.timebase === 'string' &&
            VALID_SCOPE_TIMEBASES.has(patch.timebase)
        ) &&
        !(
            typeof patch.timebase === 'number' &&
            Number.isFinite(patch.timebase) &&
            patch.timebase > 0
        )
    ) {
        return false;
    }
    if (patch.trigger !== undefined) {
        const t = patch.trigger;
        const ok =
            typeof t === 'boolean' ||
            (typeof t === 'number' && Number.isFinite(t)) ||
            t === 'single' ||
            (Array.isArray(t) &&
                t.length === 2 &&
                t[0] === 'single' &&
                typeof t[1] === 'number' &&
                Number.isFinite(t[1]));
        if (!ok) {
            return false;
        }
    }
    if (patch.triggerSource !== undefined && patch.triggerSource !== null) {
        const src = patch.triggerSource;
        const ok =
            src === 'L' ||
            src === 'R' ||
            (typeof src === 'number' &&
                Number.isInteger(src) &&
                src >= 0 &&
                src <= 64) ||
            (Array.isArray(src) &&
                src.length === 2 &&
                typeof src[0] === 'number' &&
                Number.isInteger(src[0]) &&
                src[0] >= 0 &&
                src[0] <= 64 &&
                (src[1] === 'L' || src[1] === 'R'));
        if (!ok) {
            return false;
        }
    }
    return true;
}

function toFieldLiteral(val: SerializedFieldValue): FieldLiteral {
    return (quote) => (val.quoted ? quoteText(val.text, quote) : val.text);
}

/** Collect every bus track/variable using `@shoreline/lang`'s `trackMixerOf`. */
function collectBusNames(
    source: string,
    dialect: PatchDialect,
    knownBus?: string,
): Set<string> {
    const parsed = parseShoreline(source, { dialect });
    const scopes = buildScopes(parsed.program);
    const buses = new Set<string>();
    if (knownBus) {
        buses.add(knownBus);
    }
    for (const stmt of parsed.program.body) {
        if (
            isTrackStatement(stmt) &&
            trackMixerOf(stmt.body, scopes) === 'bus'
        ) {
            buses.add(stmt.name.value);
        }
    }
    return buses;
}

function findTrackByName(
    source: string,
    trackName: string,
    dialect: PatchDialect,
): TrackStatement | undefined {
    const parsed = parseShoreline(source, { dialect });
    return parsed.program.body.find(
        (stmt): stmt is TrackStatement =>
            isTrackStatement(stmt) && stmt.name.value === trackName,
    );
}

/**
 * Syntax safety guard: ensures `after` introduces neither new broken statements
 * nor new Shoreline diagnostics compared to `before`. Computes the changed span
 * strictly in `before` coordinates so multi-op sequential edits never misalign.
 */
function passesSyntaxGuard(
    before: string,
    after: string,
    dialect: PatchDialect,
): boolean {
    const beforeParsed = parseShoreline(before, { dialect });
    const afterParsed = parseShoreline(after, { dialect });
    if (afterParsed.broken.length > beforeParsed.broken.length) {
        return false;
    }
    if (!beforeParsed.recovered && afterParsed.recovered) {
        return false;
    }
    const minLen = Math.min(before.length, after.length);
    let diffStart = 0;
    while (
        diffStart < minLen &&
        before.charCodeAt(diffStart) === after.charCodeAt(diffStart)
    ) {
        diffStart++;
    }
    let suffix = 0;
    while (
        suffix < minLen - diffStart &&
        before.charCodeAt(before.length - 1 - suffix) ===
            after.charCodeAt(after.length - 1 - suffix)
    ) {
        suffix++;
    }
    const diffEnd = before.length - suffix;
    const totalGrowth = after.length - before.length;
    const key = (end: number, { code }: ShorelineDiagnostic) =>
        `${end}:${code}`;
    const shiftedBefore = beforeParsed.diagnostics.flatMap((d) =>
        d.end <= diffStart
            ? [key(d.end, d)]
            : d.end >= diffEnd
              ? [key(d.end + totalGrowth, d)]
              : [],
    );
    return (
        firstNewError(shiftedBefore, afterParsed.diagnostics, (d) =>
            key(d.end, d),
        ) === undefined
    );
}

function finalizeEdits(
    source: string,
    nextSource: string,
    edits: SourceEdit[],
    dialect: PatchDialect,
    extra?: { dropsTrack?: boolean },
): ComputedControlCommit {
    const nonEmpty = edits.filter(
        (e) => e.start !== e.end || e.text.length > 0,
    );
    if (source === nextSource || nonEmpty.length === 0) {
        return { result: { applied: false, reason: 'no-change' } };
    }
    if (!passesSyntaxGuard(source, nextSource, dialect)) {
        return { result: { applied: false, reason: 'syntax-guard' } };
    }
    return {
        edits: nonEmpty,
        nextSource,
        result: {
            applied: true,
            ...(extra?.dropsTrack ? { dropsTrack: true } : {}),
        },
    };
}

function fail(
    reason: NonNullable<ControlCommitResult['reason']>,
): ComputedControlCommit {
    return { result: { applied: false, reason } };
}

function commitSlider(
    source: string,
    intent: Extract<SemanticControlIntent, { kind: 'slider' }>,
    dialect: PatchDialect,
): ComputedControlCommit {
    if (!Number.isFinite(intent.value)) {
        return fail('invalid');
    }
    const targetKey = controlKey({ group: intent.group, label: intent.label });
    const extracted = extractControls(source, dialect);
    const slider = extracted.sliders.find((s) => controlKey(s) === targetKey);
    if (!slider || 'incomplete' in slider) {
        return fail('missing');
    }
    const clamped = Math.min(slider.max, Math.max(slider.min, intent.value));
    const currentChar = source[slider.valueRange.start] ?? "'";
    const replacement = sliderLiteral(slider.unit, clamped, currentChar).text;
    const edit: SourceEdit = {
        end: slider.valueRange.end,
        start: slider.valueRange.start,
        text: replacement,
    };
    return finalizeEdits(source, applyEdit(source, edit), [edit], dialect);
}

function commitButton(
    source: string,
    intent: Extract<SemanticControlIntent, { kind: 'button' }>,
    dialect: PatchDialect,
): ComputedControlCommit {
    const targetKey = controlKey({ group: intent.group, label: intent.label });
    const extracted = extractControls(source, dialect);
    const button = extracted.buttons.find((b) => controlKey(b) === targetKey);
    if (
        !button ||
        'incomplete' in button ||
        button.mode !== 'toggle' ||
        !button.stateRange
    ) {
        return fail('missing');
    }
    const edit: SourceEdit = {
        end: button.stateRange.end,
        start: button.stateRange.start,
        text: intent.pressed ? 'true' : 'false',
    };
    return finalizeEdits(source, applyEdit(source, edit), [edit], dialect);
}

function commitGroupCollapse(
    source: string,
    intent: Extract<SemanticControlIntent, { kind: 'groupCollapse' }>,
    style: CodeStyle,
    dialect: PatchDialect,
): ComputedControlCommit {
    const targetKey = controlKey({ group: intent.group, label: intent.label });
    const extracted = extractControls(source, dialect);
    const group = extracted.groups.find((g) => controlKey(g) === targetKey);
    if (!group) {
        return fail('missing');
    }
    const edit = groupCollapseEdit(
        source,
        group.callStart,
        intent.collapsed,
        style,
        dialect,
    );
    if (!edit) {
        return fail('no-change');
    }
    return finalizeEdits(source, applyEdit(source, edit), [edit], dialect);
}

function commitMixer(
    source: string,
    intent: Extract<SemanticControlIntent, { kind: 'mixer' }>,
    style: CodeStyle,
    dialect: PatchDialect,
    fromTrackOverride?: boolean,
): ComputedControlCommit {
    if (intent.main) {
        if (intent.action.type !== 'gain') {
            return fail('invalid');
        }
        const val = intent.action.value;
        if (val === null || !Number.isFinite(val)) {
            return fail('invalid');
        }
        const edit = computeSetMainGainEdit(source, val, dialect);
        if (!edit) {
            return fail('no-change');
        }
        return finalizeEdits(source, applyEdit(source, edit), [edit], dialect);
    }

    const track = findTrackByName(source, intent.trackKey, dialect);
    if (!track) {
        return fail('missing');
    }
    const anchor = track.label.start;

    if (intent.action.type === 'state') {
        const [, currentFlags] = splitTrackPrefix(track.label.raw);
        const nextState = {
            mute:
                intent.action.prop === 'mute'
                    ? intent.action.value
                    : currentFlags.mute,
            solo:
                intent.action.prop === 'solo'
                    ? intent.action.value
                    : currentFlags.solo,
        };
        const edit = computeTrackStateEdit(
            source,
            anchor,
            intent.trackKey,
            nextState,
            dialect,
        );
        if (!edit) {
            return fail('no-change');
        }
        return finalizeEdits(source, applyEdit(source, edit), [edit], dialect);
    }

    const fromTrack =
        fromTrackOverride !== undefined
            ? fromTrackOverride
            : Boolean(intent.action.fromTrack);

    if (intent.action.type === 'gain' || intent.action.type === 'pan') {
        const val = intent.action.value;
        if (val !== null && !Number.isFinite(val)) {
            return fail('invalid');
        }
        const edit = computeTrackOptionEdit(
            source,
            anchor,
            intent.trackKey,
            intent.action.type,
            val,
            fromTrack,
            style,
            dialect,
        );
        if (!edit) {
            return fail('no-change');
        }
        return finalizeEdits(source, applyEdit(source, edit), [edit], dialect, {
            dropsTrack: edit.dropsTrack,
        });
    }

    // 'send' or 'removeSend'
    if (intent.action.type !== 'send' && intent.action.type !== 'removeSend') {
        return fail('invalid');
    }
    const { target } = intent.action;
    if (!isIdentifierText(target)) {
        return fail('invalid');
    }
    const val = intent.action.type === 'send' ? intent.action.value : null;
    if (val !== null && !Number.isFinite(val)) {
        return fail('invalid');
    }
    const buses = collectBusNames(
        source,
        dialect,
        intent.action.type === 'removeSend' ? target : undefined,
    );
    if (intent.action.type === 'send' && !buses.has(target)) {
        return fail('invalid');
    }
    const edit = computeTrackSendEdit(
        source,
        anchor,
        intent.trackKey,
        target,
        val,
        fromTrack,
        buses,
        style,
        dialect,
    );
    if (!edit) {
        return fail('no-change');
    }
    return finalizeEdits(source, applyEdit(source, edit), [edit], dialect, {
        dropsTrack: edit.dropsTrack,
    });
}

function commitEq(
    source: string,
    intent: Extract<SemanticControlIntent, { kind: 'eq' }>,
    anchor: number | undefined,
    style: CodeStyle,
    dialect: PatchDialect,
): ComputedControlCommit {
    if (anchor === undefined || !Number.isInteger(anchor) || anchor < 0) {
        return fail('missing');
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
            return fail('stale');
        }
        if (!res.edit) {
            return fail('no-change');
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
                return fail('invalid');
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
                // Skip non-literal expressions rather than aborting valid sibling ops.
                if (res.reason === 'skipped') {
                    continue;
                }
                return fail('stale');
            }
            if (res.edit) {
                current = applyEdit(current, res.edit);
                edits.push(res.edit);
            }
        } else if (op.kind === 'add') {
            const fields: Partial<Record<EqField, FieldLiteral>> = {};
            for (const [k, v] of Object.entries(op.fields)) {
                if (!EQ_FIELDS.has(k)) {
                    return fail('invalid');
                }
                if (v) {
                    if (!validateSerializedEqField(v)) {
                        return fail('invalid');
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
                return fail('stale');
            }
            if (res.edit) {
                current = applyEdit(current, res.edit);
                edits.push(res.edit);
            }
        } else if (op.kind === 'remove') {
            if (!Number.isInteger(op.index) || op.index < 0) {
                return fail('invalid');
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
                return fail('stale');
            }
            if (res.edit) {
                current = applyEdit(current, res.edit);
                edits.push(res.edit);
            }
        } else {
            return fail('invalid');
        }
    }
    return finalizeEdits(source, current, edits, dialect);
}

function validateKeyframeStructuralOp(
    op: Extract<
        Extract<SemanticControlIntent, { kind: 'keyframes' }>['ops'][number],
        { kind: 'structural' }
    >['op'],
    expectedCount: number,
): boolean {
    if (op.kind === 'curve') {
        return (
            op.numbers === null ||
            (Array.isArray(op.numbers) &&
                op.numbers.length <= 4 &&
                op.numbers.every(isStrictNumericLiteral))
        );
    }
    if (op.kind === 'add') {
        return (
            isStrictNumericLiteral(op.value) &&
            (op.position === null || isStrictNumericLiteral(op.position))
        );
    }
    if (op.kind === 'position') {
        return isStrictNumericLiteral(op.position);
    }
    if (op.kind === 'wrap') {
        return typeof op.wrap === 'boolean';
    }
    if (op.kind === 'split') {
        return (
            Number.isInteger(op.index) &&
            Number.isInteger(op.lanes) &&
            op.lanes >= 2 &&
            op.lanes <= 64
        );
    }
    if (op.kind === 'rewrite') {
        return (
            Array.isArray(op.entries) &&
            op.entries.length <= 512 &&
            op.entries.every((entry) =>
                entry.keep !== undefined
                    ? Number.isInteger(entry.keep) &&
                      entry.keep >= 0 &&
                      entry.keep < expectedCount &&
                      isStrictNumericLiteral(entry.position)
                    : isSafeKeyframeEntryText(entry.text),
            )
        );
    }
    if (op.kind === 'remove') {
        return Number.isInteger(op.index) && op.index >= 0;
    }
    if (op.kind === 'value') {
        return (
            Number.isInteger(op.index) &&
            op.index >= 0 &&
            Number.isInteger(op.lane) &&
            op.lane >= 0
        );
    }
    return false;
}

function commitKeyframes(
    source: string,
    intent: Extract<SemanticControlIntent, { kind: 'keyframes' }>,
    anchor: number | undefined,
    style: CodeStyle,
    dialect: PatchDialect,
): ComputedControlCommit {
    if (anchor === undefined || !Number.isInteger(anchor) || anchor < 0) {
        return fail('missing');
    }
    if (!Number.isInteger(intent.expectedCount) || intent.expectedCount < 0) {
        return fail('invalid');
    }
    let current = source;
    const edits: SourceEdit[] = [];
    for (const op of intent.ops) {
        if (op.kind === 'setLiteral') {
            if (!isStrictNumericLiteral(op.text)) {
                return fail('invalid');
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
                    return fail('stale');
                }
                if (res.edit) {
                    current = applyEdit(current, res.edit);
                    edits.push(res.edit);
                }
            } else {
                // Non-literal or count-mismatched value: check whether the list
                // itself is stale by probing a no-op count check via spans.
                const probe = computeKeyframesSourceEdit(
                    current,
                    anchor,
                    intent.expectedCount,
                    { index: op.index, kind: 'curve', numbers: null },
                    style,
                    dialect,
                );
                if (!probe.ok && probe.reason !== 'skipped') {
                    return fail('stale');
                }
            }
        } else {
            if (!validateKeyframeStructuralOp(op.op, intent.expectedCount)) {
                return fail('invalid');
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
                return fail('stale');
            }
            if (res.edit) {
                current = applyEdit(current, res.edit);
                edits.push(res.edit);
            }
        }
    }
    return finalizeEdits(source, current, edits, dialect);
}

function commitScope(
    source: string,
    intent: Extract<SemanticControlIntent, { kind: 'scope' }>,
    anchor: number | undefined,
    style: CodeStyle,
    dialect: PatchDialect,
): ComputedControlCommit {
    if (anchor === undefined || !Number.isInteger(anchor) || anchor < 0) {
        return fail('missing');
    }
    if (!isValidScopePatch(intent.patch)) {
        return fail('invalid');
    }
    const edit = editScopeConfig(source, anchor, intent.patch, style, dialect);
    if (!edit) {
        return fail('no-change');
    }
    return finalizeEdits(source, applyEdit(source, edit), [edit], dialect);
}

export interface ControlCommitOptions {
    style?: CodeStyle;
    /** Resolved character anchor from Yjs RelativePosition (overrides `anchorOffset`). */
    resolvedAnchor?: number;
    /** Override `fromTrack` when Host has already dropped `.track(...)` on this track. */
    fromTrackOverride?: boolean;
}

/**
 * Resolve and compute a single semantic control intent against `source`.
 * Pure and deterministic — never mutates inputs.
 */
export function computeSemanticControlCommit(
    source: string,
    intent: SemanticControlIntent,
    styleOrOptions: CodeStyle | ControlCommitOptions = DEFAULT_STYLE,
): ComputedControlCommit {
    const opts: ControlCommitOptions =
        'quote' in styleOrOptions ? { style: styleOrOptions } : styleOrOptions;
    const style = opts.style ?? DEFAULT_STYLE;
    const dialect = dialectForPath(intent.bufferPath);

    switch (intent.kind) {
        case 'slider':
            return commitSlider(source, intent, dialect);
        case 'button':
            return commitButton(source, intent, dialect);
        case 'groupCollapse':
            return commitGroupCollapse(source, intent, style, dialect);
        case 'mixer':
            return commitMixer(
                source,
                intent,
                style,
                dialect,
                opts.fromTrackOverride,
            );
        case 'eq':
            return commitEq(
                source,
                intent,
                opts.resolvedAnchor ?? intent.anchorOffset,
                style,
                dialect,
            );
        case 'keyframes':
            return commitKeyframes(
                source,
                intent,
                opts.resolvedAnchor ?? intent.anchorOffset,
                style,
                dialect,
            );
        case 'scope':
            return commitScope(
                source,
                intent,
                opts.resolvedAnchor ?? intent.anchorOffset,
                style,
                dialect,
            );
    }
}
