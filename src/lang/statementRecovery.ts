import { getLineInfo, tokTypes, type Options } from 'acorn';
import { isIdentifierStart } from 'typescript-7/ast/scanner';
import { StrictShorelineParser, StrictShorelineV2Parser } from './acornPlugin';
import type {
    Comment,
    Program,
    ShorelineDiagnostic,
    SourceSpan,
    Statement,
} from './ast';
import { codeLineStarts } from './brokenLines';
import { isBindingColon } from './colonPlugin';
import { diagnostic } from './diagnostics';
import type { PatchDialect } from './dialect';
import { trimmed } from './edits/sourceText';
import { BINDING_MESSAGES } from './hoistAnalysis';
import { parseLoosely } from './looseRecovery';
import type { GrammarError, LenientParser } from './lenientPlugin';
import { NAME_PART } from './nodeQueries';
import type { AcornError, ParserConstructor } from './parserInternals';
import { parseTrackLabel } from './trackLabels';

/**
 * The text from a statement that does not parse up to the next one that does,
 * or the end of the patch, and why it does not parse.
 */
export interface BrokenStatement extends SourceSpan {
    diagnostic: ShorelineDiagnostic;
    /** Set where the code nests too deeply to read any of it. */
    tooDeep?: true;
}

export interface ParsedProgram {
    program: Program;
    comments: Comment[];
    /** In source order. */
    broken: BrokenStatement[];
    /** None in a patch that does not parse. */
    grammarErrors: readonly GrammarError[];
}

const UNREADABLE =
    'This statement could not be read. It may be nested too deeply.';

const StrictParser =
    StrictShorelineParser as unknown as ParserConstructor<LenientParser>;
const StrictV2Parser =
    StrictShorelineV2Parser as unknown as ParserConstructor<LenientParser>;

function strictParserFor(
    dialect: PatchDialect,
): ParserConstructor<LenientParser> {
    return dialect === 'sl2' ? StrictV2Parser : StrictParser;
}

function parserOptions(comments: Comment[]): Options {
    const seen = new Set<number>();
    return {
        allowReturnOutsideFunction: true,
        allowSuperOutsideMethod: true,
        checkPrivateFields: false,
        ecmaVersion: 'latest',
        locations: true,
        onComment: (block, value, start, end, startLoc, endLoc) => {
            if (seen.has(start)) {
                return;
            }
            seen.add(start);
            comments.push({
                end,
                loc:
                    startLoc && endLoc
                        ? { end: endLoc, start: startLoc }
                        : undefined,
                range: [start, end],
                start,
                type: block ? 'Block' : 'Line',
                value,
            });
        },
        ranges: true,
        sourceType: 'module',
    };
}

interface StatementRun {
    body: Statement[];
    comments: Comment[];
    grammarErrors: readonly GrammarError[];
    /** The statement that does not parse, if one does not. */
    failure: { start: number; error: AcornError } | null;
}

/**
 * What the parser threw at the statement from `start`, as a syntax error. It
 * throws other errors where code nests deeper than the call stack.
 */
function parseError(thrown: unknown, start: number): AcornError {
    return thrown instanceof SyntaxError
        ? (thrown as AcornError)
        : Object.assign(new SyntaxError(UNREADABLE), {
              pos: start,
              raisedAt: start,
          });
}

/**
 * Whether cutting a broken `.sl2` statement at `tokenStart` would steal a
 * column-0 `.sl2` top-level declaration (`label: ...`, `const ...`, `type ...`,
 * `interface ...`) on a later line onto the broken statement
 * (e.g. `bass: $saw('c2').\nlead: $sine('e4')` or `bass: $saw('c2').\nconst y = 1`).
 */
function cutsIntoSl2TopLevelStarter(
    source: string,
    statementStart: number,
    tokenStart: number,
): boolean {
    let lineStart = tokenStart;
    while (
        lineStart > statementStart &&
        source[lineStart - 1] !== '\n' &&
        source[lineStart - 1] !== '\r' &&
        source[lineStart - 1] !== '\u2028' &&
        source[lineStart - 1] !== '\u2029'
    ) {
        lineStart -= 1;
    }
    if (lineStart <= statementStart) {
        return false;
    }
    const prefix = source.slice(lineStart, tokenStart);
    if (prefix.length === 0 || /^\s/.test(prefix)) {
        return false;
    }
    if (/^(?:const|type|interface)\s+$/.test(prefix)) {
        return true;
    }
    if (source[tokenStart] !== ':' || isBindingColon(source, tokenStart + 1)) {
        return false;
    }
    const label = prefix.trimEnd();
    return label.length > 0 && !('error' in parseTrackLabel(label));
}

/** Parses the statements from `start` on, until one does not parse. */
function parseRun(
    source: string,
    start: number,
    dialect: PatchDialect,
): StatementRun {
    const comments: Comment[] = [];
    const body: Statement[] = [];
    const ParserCtor = strictParserFor(dialect);
    const parser = new ParserCtor(parserOptions(comments), source, start);
    let statementStart = start;
    try {
        parser.nextToken();
        while (parser.type !== tokTypes.eof) {
            statementStart = parser.start;
            body.push(parser.parseStatement(null, true, {}));
        }
        parser.adaptDirectivePrologue(body);
        const { grammarErrors } = parser;
        return { body, comments, failure: null, grammarErrors };
    } catch (thrown) {
        const error = parseError(thrown, statementStart);
        const before = comments.filter((c) => c.start < statementStart);
        const { tokenStart = -1 } = error;
        if (
            tokenStart > statementStart &&
            tokenStart < source.length &&
            !(
                dialect === 'sl2' &&
                cutsIntoSl2TopLevelStarter(source, statementStart, tokenStart)
            )
        ) {
            // The parser reads one token past the end of a statement.
            const cut = parseRun(
                source.slice(0, tokenStart),
                statementStart,
                dialect,
            );
            if (!cut.failure) {
                return {
                    body: [...body, ...cut.body],
                    comments: [...before, ...cut.comments],
                    failure: { error, start: tokenStart },
                    grammarErrors: [],
                };
            }
        }
        return {
            body,
            comments: before,
            failure: { error, start: statementStart },
            grammarErrors: [],
        };
    }
}

/**
 * The statements after the broken one at `start`: from the next line that
 * starts in column 0 with a name and parses.
 */
function nextRun(
    source: string,
    start: number,
    dialect: PatchDialect,
): { start: number; run: StatementRun } | null {
    for (const at of codeLineStarts(source, start)) {
        if (at < source.length && isIdentifierStart(source.codePointAt(at)!)) {
            const run = parseRun(source, at, dialect);
            if (run.body.length > 0) {
                return { run, start: at };
            }
        }
    }
    return null;
}

const TOKEN = new RegExp(`${NAME_PART}+|.`, 'uy');
const REST_OF_LINE = /.*/y;
const LAST_TOKEN = new RegExp(`(?:${NAME_PART}+|.)$`, 'su');

/** What `pattern` finds at `pos`, without spaces after it. */
function spanAt(source: string, pos: number, pattern: RegExp): SourceSpan {
    pattern.lastIndex = pos;
    const found = pattern.exec(source)?.[0] ?? '';
    return { end: pos + found.trimEnd().length, start: pos };
}

/** The last token of `[start, end)`, before any spaces. */
function lastToken(source: string, { start, end }: SourceSpan): SourceSpan {
    const text = source.slice(start, end).trimEnd();
    const token = LAST_TOKEN.exec(text)?.[0] ?? '';
    return {
        end: start + text.length,
        start: start + text.length - token.length,
    };
}

/** The `:=` with a character at `pos`, if one has. */
function bindingOperatorAt(source: string, pos: number): SourceSpan | null {
    const start = source[pos] === '=' ? pos - 1 : pos;
    return source[start] === ':' && isBindingColon(source, start + 1)
        ? { end: start + 2, start }
        : null;
}

/** Why `[start, end)` does not parse, placed on one of its own tokens. */
function syntaxDiagnostic(
    source: string,
    span: SourceSpan,
    comments: readonly Comment[],
    error: AcornError,
    dialect: PatchDialect,
): ShorelineDiagnostic {
    const reason =
        error.pos < span.end
            ? error
            : (parseRun(source.slice(0, span.end), span.start, dialect).failure
                  ?.error ?? error);
    const message = reason.message.replace(/\s*\(\d+:\d+\)$/, '');
    const end = trimmed(source, comments, span).end;
    const pos = Math.max(span.start, reason.pos);
    const ranOut = pos >= end && end > span.start;
    const operator =
        reason.tokenStart === undefined ? bindingOperatorAt(source, pos) : null;
    const found =
        operator ??
        spanAt(
            source,
            pos,
            message.startsWith('Unterminated') ? REST_OF_LINE : TOKEN,
        );
    const at = ranOut
        ? lastToken(source, { end, start: span.start })
        : found.end > found.start
          ? found
          : lastToken(source, { end: pos, start: span.start });
    return diagnostic(
        'SYNTAX',
        at,
        ranOut && message === 'Unexpected token'
            ? 'This statement is unfinished'
            : operator
              ? BINDING_MESSAGES.NOT_A_NAME
              : message,
    );
}

function programNode(
    source: string,
    body: Statement[],
    comments: Comment[],
    dialect: PatchDialect,
): Program {
    const { length } = source;
    return {
        body,
        comments,
        dialect,
        end: length,
        loc: {
            end: getLineInfo(source, length),
            start: getLineInfo(source, 0),
        },
        range: [0, length],
        sourceType: 'module',
        start: 0,
        type: 'Program',
    };
}

/** Parses a patch, or throws at its first syntax error. */
export function parseStrictly(
    source: string,
    dialect: PatchDialect = 'sl',
): ParsedProgram {
    const { body, comments, failure, grammarErrors } = parseRun(
        source,
        0,
        dialect,
    );
    if (failure) {
        throw failure.error;
    }
    return {
        broken: [],
        comments,
        grammarErrors,
        program: programNode(source, body, comments, dialect),
    };
}

/** Parses a patch one statement at a time, reading past broken ones. */
export function parseRecovering(
    source: string,
    dialect: PatchDialect = 'sl',
): ParsedProgram {
    const body: Statement[] = [];
    const broken: BrokenStatement[] = [];
    const comments = new Map<number, Comment>();
    const keep = (found: readonly Comment[]): void =>
        found.forEach((comment) => comments.set(comment.start, comment));

    const first = parseRun(source, 0, dialect);
    let run: StatementRun | null = first;
    while (run) {
        body.push(...run.body);
        keep(run.comments);
        if (!run.failure) {
            break;
        }
        const { error, start } = run.failure;
        const next = nextRun(source, start, dialect);
        const span = { end: next?.start ?? source.length, start };
        const looseComments: Comment[] = [];
        const loose =
            error.message === UNREADABLE
                ? null
                : parseLoosely(source, span, {
                      ...parserOptions(looseComments),
                      sourceType: 'script',
                  });
        body.push(...(loose ?? []));
        keep(looseComments);
        broken.push({
            ...span,
            diagnostic: syntaxDiagnostic(
                source,
                span,
                looseComments,
                error,
                dialect,
            ),
            ...(loose ? {} : { tooDeep: true }),
        });
        run = next?.run ?? null;
    }
    const ordered = [...comments.values()].sort((a, b) => a.start - b.start);
    return {
        broken,
        comments: ordered,
        grammarErrors: first.grammarErrors,
        program: programNode(source, body, ordered, dialect),
    };
}
