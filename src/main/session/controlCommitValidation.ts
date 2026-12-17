import {
    booleanLiteral,
    codeStyleFromPrettier,
    elementsOf,
    expressionOf,
    firstNewError,
    isIdentifier,
    parseShoreline,
    quoteText,
    signedNumericLiteral,
    stringLiteral,
    type CodeStyle,
    type EqField,
    type FieldLiteral,
    type PatchDialect,
    type ScopeConfigPatch,
    type ShorelineDiagnostic,
    type SourceEdit,
} from '@shoreline/lang';
import { resolvePrettierOptions } from '../../shared/dsl/prettierOptions';
import type {
    ControlCommitResult,
    SemanticControlIntent,
    SerializedFieldValue,
} from '../../shared/sessionTypes';

export const DEFAULT_STYLE: CodeStyle = codeStyleFromPrettier(
    resolvePrettierOptions(),
);

export const EQ_FIELDS: ReadonlySet<string> = new Set<EqField>([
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

export function failCommit(
    reason: NonNullable<ControlCommitResult['reason']>,
): ComputedControlCommit {
    return { result: { applied: false, reason } };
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
export function isStrictNumericLiteral(text: string): boolean {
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
export function isIdentifierText(text: string): boolean {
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
export function validateSerializedEqField(val: SerializedFieldValue): boolean {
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

export function validateKeyframeStructuralOp(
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

export function isValidScopePatch(patch: ScopeConfigPatch): boolean {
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

export function toFieldLiteral(val: SerializedFieldValue): FieldLiteral {
    return (quote) => (val.quoted ? quoteText(val.text, quote) : val.text);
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

export function finalizeEdits(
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
