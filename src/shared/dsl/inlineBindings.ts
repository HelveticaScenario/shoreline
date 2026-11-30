/**
 * Inline bindings: `name := value` binds `name` to `value` where it is
 * written, as `$sine(seq := $`c e`).amp($perc(seq))` does, and the name is
 * read from there to the end of its scope. `name: Type := value` gives the
 * name a type. A patch with bindings runs, and is type-checked, as the
 * TypeScript it means: each binding hoisted to a `const` just before its
 * statement, in the order the values finish, and replaced by its name.
 *
 *     $sine(seq := $`c e`).amp($perc(seq))
 *
 * reads as
 *
 *     const seq = $`c e`;
 *     $sine(seq).amp($perc(seq))
 *
 * At the start of a statement, `name:` is a track label, so `out: seq := x`
 * labels a track `out` and binds `seq`.
 *
 * A binding belongs to the block it is written in: a function's body, an `if`
 * branch, a loop's body. A body written without braces is given them, and an
 * arrow function's expression body becomes a block that returns it, so
 * `(n) => $saw(v := n)` reads as `(n) => { const v = n; return $saw(v) }`.
 * A binding in a branch of an expression (`?:`, `&&`, `||`, `??`, `?.`)
 * belongs to that branch, which becomes a function called where it stands, so
 * the value is made only when the branch is taken: `x ? $sine(a := 1) : 0`
 * reads as `x ? (() => { const a = 1; return $sine(a) })() : 0`. A binding in
 * a loop's condition, a parameter's default or a class field is reported
 * rather than hoisted.
 */
import type * as TS from 'typescript';

export interface InlineBinding {
    /** The span of the bound name. */
    nameStart: number;
    nameEnd: number;
    /** The span of the type the name is given, when it has one. */
    type: { start: number; end: number } | null;
    /** The span of the bound value. */
    valueStart: number;
    valueEnd: number;
    /** Where the binding's `const` goes. */
    hoist: Hoist;
}

/**
 * Where a binding is hoisted to: before a statement in a block, or into braces
 * written around `[start, end)`, a body that has none: a statement, an
 * arrow function's expression, which the braces return, or a branch of an
 * expression, which a function written around the braces returns.
 */
export interface Hoist {
    body: 'statement' | 'braceless' | 'arrow' | 'branch';
    start: number;
    end: number;
}

export interface BindingError {
    start: number;
    end: number;
    message: string;
    /** Where the refused binding's value starts, when it has one: the patch
     *  reads as the value alone there. */
    valueStart: number | null;
}

/** A run of the desugared text: copied from the patch, or written for it. */
export interface Segment {
    /** Offset of the run in the desugared text. */
    start: number;
    length: number;
    /** Offset the run copies in the patch, or null for written text. */
    source: number | null;
}

export interface Desugared {
    /** The TypeScript the patch means. */
    text: string;
    /** Every run of `text`, in order. */
    segments: Segment[];
    bindings: InlineBinding[];
    errors: BindingError[];
}

const UNSUPPORTED_IN_SUSPENDING_BRANCH =
    'Inline bindings (`:=`) are not supported in a branch of `?:`, `&&`, `||`, `??` or `?.` that uses `await` or `yield` yet.';
const UNSUPPORTED_IN_LOOP_HEAD =
    "Inline bindings (`:=`) are not supported in a loop's condition or update yet.";
const UNSUPPORTED_IN_SIGNATURE =
    "Inline bindings (`:=`) are not supported in a parameter's default or a class field yet.";
const NOT_A_NAME = '`:=` binds a name: write `name := value`.';

/** A `:=` the scanner found, and the name and type a binding reading gives it. */
interface Operator {
    /** Offset of the `:`; the `=` follows it. */
    at: number;
    /** The name just before it, when there is one. */
    name: { start: number; end: number } | null;
    /** A `name: Type` before it, when the tokens read as one. */
    typed: {
        name: { start: number; end: number };
        type: { start: number; end: number };
    } | null;
}

interface Token {
    kind: TS.SyntaxKind;
    start: number;
    end: number;
}

/** The patch's tokens, strings, templates, comments and regexes whole. */
function tokensOf(ts: typeof TS, source: string): Token[] {
    const scanner = ts.createScanner(
        ts.ScriptTarget.Latest,
        true,
        ts.LanguageVariant.Standard,
        source,
    );
    const tokens: Token[] = [];
    // Each open `{`, true when it opens a template's `${`.
    const braces: boolean[] = [];
    const endsValue = (kind: TS.SyntaxKind | undefined) =>
        kind === ts.SyntaxKind.Identifier ||
        kind === ts.SyntaxKind.CloseParenToken ||
        kind === ts.SyntaxKind.CloseBracketToken ||
        kind === ts.SyntaxKind.CloseBraceToken ||
        kind === ts.SyntaxKind.NumericLiteral ||
        kind === ts.SyntaxKind.StringLiteral ||
        kind === ts.SyntaxKind.NoSubstitutionTemplateLiteral ||
        kind === ts.SyntaxKind.TemplateTail ||
        kind === ts.SyntaxKind.ThisKeyword ||
        kind === ts.SyntaxKind.TrueKeyword ||
        kind === ts.SyntaxKind.FalseKeyword ||
        kind === ts.SyntaxKind.NullKeyword;
    for (;;) {
        let kind = scanner.scan();
        if (kind === ts.SyntaxKind.EndOfFileToken) {
            return tokens;
        }
        if (kind === ts.SyntaxKind.OpenBraceToken) {
            braces.push(false);
        } else if (kind === ts.SyntaxKind.TemplateHead) {
            braces.push(true);
        } else if (kind === ts.SyntaxKind.CloseBraceToken) {
            if (braces.pop()) {
                kind = scanner.reScanTemplateToken(false);
                if (kind === ts.SyntaxKind.TemplateMiddle) {
                    braces.push(true);
                }
            }
        } else if (
            (kind === ts.SyntaxKind.SlashToken ||
                kind === ts.SyntaxKind.SlashEqualsToken) &&
            !endsValue(tokens.at(-1)?.kind)
        ) {
            kind = scanner.reScanSlashToken();
        }
        tokens.push({
            end: scanner.getTokenEnd(),
            kind,
            start: scanner.getTokenStart(),
        });
    }
}

const OPENERS = new Set<number>();
const CLOSERS = new Set<number>();

/** Every `:=` in `source`, read from its tokens. */
function operatorsOf(ts: typeof TS, source: string): Operator[] {
    if (OPENERS.size === 0) {
        OPENERS.add(ts.SyntaxKind.OpenParenToken);
        OPENERS.add(ts.SyntaxKind.OpenBracketToken);
        OPENERS.add(ts.SyntaxKind.OpenBraceToken);
        OPENERS.add(ts.SyntaxKind.LessThanToken);
        CLOSERS.add(ts.SyntaxKind.CloseParenToken);
        CLOSERS.add(ts.SyntaxKind.CloseBracketToken);
        CLOSERS.add(ts.SyntaxKind.CloseBraceToken);
        CLOSERS.add(ts.SyntaxKind.GreaterThanToken);
    }
    if (!source.includes(':=')) {
        return [];
    }
    const tokens = tokensOf(ts, source);
    const operators: Operator[] = [];
    const isName = (token: Token | undefined) =>
        token?.kind === ts.SyntaxKind.Identifier;
    for (let i = 0; i + 1 < tokens.length; i++) {
        const colon = tokens[i];
        const equals = tokens[i + 1];
        if (
            colon.kind !== ts.SyntaxKind.ColonToken ||
            equals.kind !== ts.SyntaxKind.EqualsToken ||
            equals.start !== colon.end
        ) {
            continue;
        }
        const before = tokens[i - 1];
        const name = isName(before)
            ? { end: before.end, start: before.start }
            : null;
        // A type runs back to a `:` at its own depth after a name.
        let typed: Operator['typed'] = null;
        let depth = 0;
        for (let j = i - 1; j > 0; j--) {
            const { kind } = tokens[j];
            if (CLOSERS.has(kind)) {
                depth++;
            } else if (OPENERS.has(kind)) {
                if (--depth < 0) {
                    break;
                }
            } else if (
                depth === 0 &&
                (kind === ts.SyntaxKind.CommaToken ||
                    kind === ts.SyntaxKind.SemicolonToken ||
                    kind === ts.SyntaxKind.EqualsToken)
            ) {
                break;
            } else if (
                depth === 0 &&
                kind === ts.SyntaxKind.ColonToken &&
                isName(tokens[j - 1])
            ) {
                if (j < i - 1) {
                    typed = {
                        name: {
                            end: tokens[j - 1].end,
                            start: tokens[j - 1].start,
                        },
                        type: { end: before.end, start: tokens[j + 1].start },
                    };
                }
                break;
            }
        }
        operators.push({ at: colon.start, name, typed });
    }
    return operators;
}

/**
 * `source` with each `:=` read as plain assignment, column for column: a
 * typed binding's `: Type :` blanked, any other `:=` as ` =`.
 */
function assignmentText(
    source: string,
    operators: readonly Operator[],
    typed: ReadonlySet<Operator>,
): string {
    let text = '';
    let at = 0;
    for (const operator of operators) {
        const from =
            typed.has(operator) && operator.typed
                ? operator.typed.name.end
                : operator.at;
        text += source.slice(at, from);
        text += `${' '.repeat(operator.at + 1 - from)}=`;
        at = operator.at + 2;
    }
    return text + source.slice(at);
}

/** The assignment whose `=` sits at `equals`, if the parse has one. */
function assignmentAt(
    ts: typeof TS,
    file: TS.SourceFile,
    equals: number,
): TS.BinaryExpression | undefined {
    let found: TS.BinaryExpression | undefined;
    const visit = (node: TS.Node): void => {
        if (found || node.getStart(file) > equals || node.end <= equals) {
            return;
        }
        if (
            ts.isBinaryExpression(node) &&
            node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
            node.operatorToken.getStart(file) === equals
        ) {
            found = node;
            return;
        }
        ts.forEachChild(node, visit);
    };
    visit(file);
    return found;
}

/** Whether a typed reading of `operator` is a binding, not a label or a key. */
function readsTyped(
    ts: typeof TS,
    file: TS.SourceFile,
    operator: Operator,
): boolean {
    const assignment = assignmentAt(ts, file, operator.at + 1);
    if (
        !assignment ||
        !ts.isIdentifier(assignment.left) ||
        assignment.left.getStart(file) !== operator.typed!.name.start
    ) {
        return false;
    }
    // A whole statement's `name:` is a track label; an object's, its key.
    const parent = assignment.parent;
    if (
        (ts.isExpressionStatement(parent) &&
            parent.expression === assignment) ||
        ts.isShorthandPropertyAssignment(parent) ||
        ts.isObjectLiteralExpression(parent)
    ) {
        return false;
    }
    // The reading parses cleanly across its statement: a ternary's `a : b`
    // read as `a` typed `b` leaves the ternary without its `:`.
    let statement: TS.Node = assignment;
    while (!ts.isSourceFile(statement.parent) && !ts.isStatement(statement)) {
        statement = statement.parent;
    }
    const start = statement.getStart(file);
    const { parseDiagnostics } = file as unknown as {
        parseDiagnostics: readonly TS.Diagnostic[];
    };
    return !parseDiagnostics.some(
        (d) => d.start! >= start && d.start! <= statement.end,
    );
}

const STATEMENT_CONTAINERS = (ts: typeof TS, node: TS.Node) =>
    ts.isSourceFile(node) ||
    ts.isBlock(node) ||
    ts.isModuleBlock(node) ||
    ts.isCaseOrDefaultClause(node);

const SHORT_CIRCUITS = new Set<TS.SyntaxKind>();

/** Whether `node` awaits or yields outside any function inside it. */
function suspends(ts: typeof TS, node: TS.Node): boolean {
    return (
        ts.isAwaitExpression(node) ||
        ts.isYieldExpression(node) ||
        (!ts.isFunctionLike(node) &&
            (ts.forEachChild(
                node,
                (child) => suspends(ts, child) || undefined,
            ) ??
                false))
    );
}

/** Where `assignment` is hoisted to, or why it cannot be. */
function hoistTarget(
    ts: typeof TS,
    file: TS.SourceFile,
    assignment: TS.Node,
): Hoist | { error: string } {
    if (SHORT_CIRCUITS.size === 0) {
        for (const kind of [
            ts.SyntaxKind.AmpersandAmpersandToken,
            ts.SyntaxKind.BarBarToken,
            ts.SyntaxKind.QuestionQuestionToken,
            ts.SyntaxKind.AmpersandAmpersandEqualsToken,
            ts.SyntaxKind.BarBarEqualsToken,
            ts.SyntaxKind.QuestionQuestionEqualsToken,
        ]) {
            SHORT_CIRCUITS.add(kind);
        }
    }
    for (let node: TS.Node = assignment; ; node = node.parent) {
        if (ts.isStatement(node)) {
            // A track label goes with its statement: the binding comes before both.
            let statement: TS.Node = node;
            while (ts.isLabeledStatement(statement.parent)) {
                statement = statement.parent;
            }
            return {
                body: STATEMENT_CONTAINERS(ts, statement.parent)
                    ? 'statement'
                    : 'braceless',
                end: statement.end,
                start: statement.getStart(file),
            };
        }
        const parent = node.parent;
        if (ts.isArrowFunction(parent) && node === parent.body) {
            return { body: 'arrow', end: node.end, start: node.getStart(file) };
        }
        if (
            ts.isFunctionLike(parent) ||
            ts.isClassLike(parent) ||
            ts.isPropertyDeclaration(parent)
        ) {
            return { error: UNSUPPORTED_IN_SIGNATURE };
        }
        if (
            (ts.isConditionalExpression(parent) && node !== parent.condition) ||
            (ts.isBinaryExpression(parent) &&
                node === parent.right &&
                SHORT_CIRCUITS.has(parent.operatorToken.kind)) ||
            (ts.isOptionalChain(parent) && node !== parent.expression)
        ) {
            return suspends(ts, node)
                ? { error: UNSUPPORTED_IN_SUSPENDING_BRANCH }
                : { body: 'branch', end: node.end, start: node.getStart(file) };
        }
        if (
            ts.isIterationStatement(parent, false) &&
            !(
                ((ts.isForInStatement(parent) || ts.isForOfStatement(parent)) &&
                    node === parent.expression) ||
                (ts.isForStatement(parent) && node === parent.initializer)
            )
        ) {
            return { error: UNSUPPORTED_IN_LOOP_HEAD };
        }
    }
}

/** `source` read with each `:=` as plain assignment, parsed. */
interface AssignmentReading {
    operators: Operator[];
    /** The operators read as typed bindings. */
    typed: Set<Operator>;
    text: string;
    file: TS.SourceFile;
}

function readAssignments(ts: typeof TS, source: string): AssignmentReading {
    const operators = operatorsOf(ts, source);
    // Read every `:=` that can be typed as typed, and back off each reading
    // the parse refuses.
    const typed = new Set(operators.filter((o) => o.typed));
    for (;;) {
        const text = assignmentText(source, operators, typed);
        const file = ts.createSourceFile(
            'patch.ts',
            text,
            ts.ScriptTarget.Latest,
            true,
            ts.ScriptKind.TS,
        );
        const refused = [...typed].filter((o) => !readsTyped(ts, file, o));
        if (refused.length === 0) {
            return { file, operators, text, typed };
        }
        for (const operator of refused) {
            typed.delete(operator);
        }
    }
}

/** A `:=` in the text `assignmentReading` gives. */
export interface ReadOperator {
    /** Offset of the `=` the `:=` reads as. */
    equals: number;
    /** The span of a typed binding's type, blanked in the reading. */
    type: { start: number; end: number } | null;
}

/**
 * `source` with each `:=` read as plain assignment, column for column, for
 * tools that parse JavaScript or TypeScript: a typed binding's `: Type :`
 * blanked, any other `:=` as ` =`. Returns `source` itself when it has none.
 */
export function assignmentReading(
    ts: typeof TS,
    source: string,
): { text: string; operators: ReadOperator[] } {
    if (!source.includes(':=')) {
        return { operators: [], text: source };
    }
    const { operators, text, typed } = readAssignments(ts, source);
    return {
        operators: operators.map((o) => ({
            equals: o.at + 1,
            type: typed.has(o) && o.typed ? o.typed.type : null,
        })),
        text,
    };
}

/** Every inline binding in `source`, and why any `:=` is not one. */
export function findInlineBindings(
    ts: typeof TS,
    source: string,
): { bindings: InlineBinding[]; errors: BindingError[] } {
    if (!source.includes(':=')) {
        return { bindings: [], errors: [] };
    }
    const { file, operators, typed } = readAssignments(ts, source);

    const bindings: InlineBinding[] = [];
    const errors: BindingError[] = [];
    for (const operator of operators) {
        const assignment = assignmentAt(ts, file, operator.at + 1);
        const name = typed.has(operator) ? operator.typed!.name : operator.name;
        if (
            !assignment ||
            !name ||
            !ts.isIdentifier(assignment.left) ||
            assignment.left.getStart(file) !== name.start
        ) {
            errors.push({
                end: operator.at + 2,
                message: NOT_A_NAME,
                start: operator.at,
                valueStart: null,
            });
            continue;
        }
        const target = hoistTarget(ts, file, assignment);
        if ('error' in target) {
            errors.push({
                end: assignment.end,
                message: target.error,
                start: name.start,
                valueStart: assignment.right.getStart(file),
            });
            continue;
        }
        bindings.push({
            hoist: target,
            nameEnd: name.end,
            nameStart: name.start,
            type: typed.has(operator) ? operator.typed!.type : null,
            valueEnd: assignment.right.end,
            valueStart: assignment.right.getStart(file),
        });
    }
    return { bindings, errors };
}

/** The TypeScript `source` means, its bindings hoisted (see the header). */
export function desugarInlineBindings(
    ts: typeof TS,
    source: string,
): Desugared {
    const { bindings, errors } = findInlineBindings(ts, source);
    if (bindings.length === 0 && errors.length === 0) {
        return {
            bindings,
            errors,
            segments:
                source.length > 0
                    ? [{ length: source.length, source: 0, start: 0 }]
                    : [],
            text: source,
        };
    }
    let text = '';
    const segments: Segment[] = [];
    const write = (written: string) => {
        if (written.length > 0) {
            segments.push({
                length: written.length,
                source: null,
                start: text.length,
            });
            text += written;
        }
    };
    const copy = (start: number, end: number) => {
        if (end > start) {
            const last = segments.at(-1);
            if (
                last?.source !== null &&
                last !== undefined &&
                last.source + last.length === start &&
                last.start + last.length === text.length
            ) {
                last.length += end - start;
            } else {
                segments.push({
                    length: end - start,
                    source: start,
                    start: text.length,
                });
            }
            text += source.slice(start, end);
        }
    };
    const hoists = new Map<number, { hoist: Hoist; group: InlineBinding[] }>();
    for (const binding of bindings) {
        const entry = hoists.get(binding.hoist.start) ?? {
            group: [],
            hoist: binding.hoist,
        };
        entry.group.push(binding);
        hoists.set(binding.hoist.start, entry);
    }
    // A value is hoisted once every binding inside it is.
    for (const { group } of hoists.values()) {
        group.sort((a, b) => a.valueEnd - b.valueEnd);
    }
    // Each binding reads as its name, and a refused one as its value alone.
    const cuts = [
        ...bindings.map((b) => ({
            end: b.valueEnd,
            keep: b.nameEnd,
            start: b.nameStart,
        })),
        ...errors
            .filter((e) => e.valueStart !== null)
            .map((e) => ({
                end: e.valueStart!,
                keep: e.start,
                start: e.start,
            })),
    ];

    const hoistGroup = (group: readonly InlineBinding[]) => {
        for (const binding of group) {
            write('const ');
            copy(binding.nameStart, binding.nameEnd);
            if (binding.type) {
                write(': ');
                copy(binding.type.start, binding.type.end);
            }
            write(' = ');
            render(binding.valueStart, binding.valueEnd);
            write(';\n');
        }
    };
    /**
     * `[start, end)` of the patch as it reads desugared. `inside` is the start
     * of a braced body being rendered, whose own bindings are already written.
     */
    const render = (start: number, end: number, inside?: number) => {
        // At one offset, hoisted bindings go before the binding that starts there.
        const events = [
            ...[...hoists.keys()]
                .filter((at) => at >= start && at < end && at !== inside)
                .map((at) => ({ at, cut: null })),
            ...cuts
                .filter((cut) => cut.start >= start && cut.end <= end)
                .map((cut) => ({ at: cut.start, cut })),
        ].sort((a, b) => a.at - b.at || (a.cut ? 1 : 0) - (b.cut ? 1 : 0));
        let at = start;
        for (const event of events) {
            if (event.at < at) {
                continue;
            }
            if (event.cut) {
                copy(at, event.cut.keep);
                at = event.cut.end;
                continue;
            }
            copy(at, event.at);
            at = event.at;
            const { group, hoist } = hoists.get(event.at)!;
            if (hoist.body === 'statement') {
                hoistGroup(group);
                continue;
            }
            write(hoist.body === 'branch' ? '(() => { ' : '{ ');
            hoistGroup(group);
            if (hoist.body !== 'braceless') {
                write('return ');
            }
            render(hoist.start, hoist.end, hoist.start);
            write(hoist.body === 'branch' ? ' })()' : ' }');
            at = hoist.end;
        }
        copy(at, end);
    };
    render(0, source.length);
    return { bindings, errors, segments, text };
}

/**
 * Offsets in desugared text read back as the patch's. A position in a run
 * written for the patch has no offset of the patch's.
 */
export class PatchOffsets {
    constructor(private readonly segments: readonly Segment[]) {}

    /** The run `offset` falls in; an offset at a run's end is that run's. */
    private segmentAt(offset: number): Segment | undefined {
        let low = 0;
        let high = this.segments.length - 1;
        while (low <= high) {
            const mid = (low + high) >> 1;
            const segment = this.segments[mid];
            if (offset < segment.start) {
                high = mid - 1;
            } else if (offset > segment.start + segment.length) {
                low = mid + 1;
            } else {
                // At a boundary, the copied run of the two.
                const next = this.segments[mid + 1];
                return offset === segment.start + segment.length &&
                    segment.source === null &&
                    next?.start === offset
                    ? next
                    : segment;
            }
        }
        return undefined;
    }

    /** The patch span `[start, end)` copies, or null unless one run copies it all. */
    spanToPatch(
        start: number,
        end: number,
    ): { start: number; end: number } | null {
        const segment = this.segmentAt(start);
        if (
            !segment ||
            segment.source === null ||
            end > segment.start + segment.length
        ) {
            return null;
        }
        const from = segment.source + start - segment.start;
        return { end: from + end - start, start: from };
    }

    /**
     * The offset at which `patchOffset` is copied, before `limit`; null when
     * no run copies it there.
     */
    fromPatch(patchOffset: number, limit = Infinity): number | null {
        for (const segment of this.segments) {
            if (
                segment.source !== null &&
                segment.start < limit &&
                patchOffset >= segment.source &&
                patchOffset <= segment.source + segment.length
            ) {
                return segment.start + patchOffset - segment.source;
            }
        }
        return null;
    }

    /** The copied runs in `[start, end)`, each with the patch offset it copies. */
    copiedIn(
        start: number,
        end: number,
    ): { start: number; length: number; source: number }[] {
        return this.segments.flatMap((segment) => {
            const from = Math.max(start, segment.start);
            const to = Math.min(end, segment.start + segment.length);
            return segment.source !== null && to > from
                ? [
                      {
                          length: to - from,
                          source: segment.source + from - segment.start,
                          start: from,
                      },
                  ]
                : [];
        });
    }
}
