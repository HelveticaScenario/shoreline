import { getLineInfo, tokTypes, type Options } from 'acorn';
import { isIdentifierStart } from 'typescript-7/ast/scanner';
import { StrictShorelineParser } from './acornPlugin';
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
    /** Those of the statements that parse. */
    grammarErrors: readonly GrammarError[];
}

const UNREADABLE =
    'This statement could not be read. It may be nested too deeply.';

const StrictParser =
    StrictShorelineParser as unknown as ParserConstructor<LenientParser>;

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

/** Reads the statements from `start` on, until one does not parse. */
function readRun(source: string, start: number): StatementRun {
    const comments: Comment[] = [];
    const body: Statement[] = [];
    const parser = new StrictParser(parserOptions(comments), source, start);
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
        return {
            body,
            comments: comments.filter((c) => c.start < statementStart),
            failure: {
                error: parseError(thrown, statementStart),
                start: statementStart,
            },
            grammarErrors: parser.grammarErrors.filter(
                ({ pos }) => pos < statementStart,
            ),
        };
    }
}

/** Words that start a top-level declaration in column 0. */
const DECLARATION_START =
    /^(?:const|let|var|function|async|class|enum|namespace|type|interface)\s/;
const LABEL_START = /^([^\s:]+)\s*:/;

/**
 * Whether the line from `at` starts its own top-level statement however its
 * text goes on: a declaration, or a track label.
 */
function startsOwnStatement(source: string, at: number): boolean {
    const line = source.slice(at, at + 200);
    if (DECLARATION_START.test(line)) {
        return true;
    }
    const label = LABEL_START.exec(line);
    return (
        label !== null &&
        !isBindingColon(source, at + label[0].length) &&
        !('error' in parseTrackLabel(label[1]))
    );
}

/**
 * The start of a line that may be new code half typed, though the statement
 * above goes on with it. The `/` of a `//` may be indented, as the lines of a
 * chain are.
 */
const MAYBE_NEW = /[ \t]*\/(?![/*])|[([+*-]|in\b/y;

/**
 * Where the statement from `start`, which does not parse, may end sooner: at
 * the token that could not be read, as the parser reads one past the end of a
 * statement, or at the last line before the error that may be new code.
 */
function earlierEnds(
    source: string,
    start: number,
    { raisedAt, tokenStart = -1 }: AcornError,
): number[] {
    const lines: number[] = [];
    for (const at of codeLineStarts(source, start)) {
        if (at >= raisedAt) {
            break;
        }
        lines.push(at);
    }
    // The name in `bass: $saw(1).⏎lead: ` is a label, and not a member.
    const line = lines.findLast((at) => at < tokenStart);
    const isToken =
        start < tokenStart &&
        tokenStart < source.length &&
        (line === undefined || !startsOwnStatement(source, line));
    const last = lines.findLast((at) => {
        MAYBE_NEW.lastIndex = at;
        return MAYBE_NEW.test(source);
    });
    return [
        ...(isToken ? [tokenStart] : []),
        ...(last === undefined ? [] : [last]),
    ];
}

/**
 * Parses the statements from `start` on, until one does not parse. One that
 * parses up to an earlier end is whole, and the text after it is broken.
 */
function parseRun(source: string, start: number): StatementRun {
    const run = readRun(source, start);
    if (!run.failure) {
        return run;
    }
    const { error, start: from } = run.failure;
    for (const end of earlierEnds(source, from, error)) {
        const cut = readRun(source.slice(0, end), from);
        if (!cut.failure) {
            return {
                body: [...run.body, ...cut.body],
                comments: [...run.comments, ...cut.comments],
                failure: { error, start: end },
                grammarErrors: [...run.grammarErrors, ...cut.grammarErrors],
            };
        }
    }
    return run;
}

/**
 * The statements after the broken one at `start`: from the next line that
 * starts in column 0 with a name and parses, or with a declaration or track
 * label of its own, which is then a broken statement on its own.
 */
function nextRun(
    source: string,
    start: number,
): { start: number; run: StatementRun } | null {
    for (const at of codeLineStarts(source, start)) {
        if (at < source.length && isIdentifierStart(source.codePointAt(at)!)) {
            const run = parseRun(source, at);
            if (run.body.length > 0 || startsOwnStatement(source, at)) {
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
): ShorelineDiagnostic {
    const reason =
        error.pos < span.end
            ? error
            : (readRun(source.slice(0, span.end), span.start).failure?.error ??
              error);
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
): Program {
    const { length } = source;
    return {
        body,
        comments,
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
export function parseStrictly(source: string): ParsedProgram {
    const { body, comments, failure, grammarErrors } = readRun(source, 0);
    if (failure) {
        throw failure.error;
    }
    return {
        broken: [],
        comments,
        grammarErrors,
        program: programNode(source, body, comments),
    };
}

/** Parses a patch one statement at a time, reading past broken ones. */
export function parseRecovering(source: string): ParsedProgram {
    const body: Statement[] = [];
    const broken: BrokenStatement[] = [];
    const comments = new Map<number, Comment>();
    const keep = (found: readonly Comment[]): void =>
        found.forEach((comment) => comments.set(comment.start, comment));

    const grammarErrors: GrammarError[] = [];
    let run: StatementRun | null = parseRun(source, 0);
    while (run) {
        body.push(...run.body);
        keep(run.comments);
        grammarErrors.push(...run.grammarErrors);
        if (!run.failure) {
            break;
        }
        const { error, start } = run.failure;
        const next = nextRun(source, start);
        const span = { end: next?.start ?? source.length, start };
        const looseComments: Comment[] = [];
        const loose =
            error.message === UNREADABLE
                ? null
                : parseLoosely(source, span, {
                      ...parserOptions(looseComments),
                      sourceType: 'script',
                  });
        // acorn-loose may end with an empty statement past the text.
        body.push(...(loose ?? []).filter((read) => read.start < span.end));
        keep(looseComments);
        broken.push({
            ...span,
            diagnostic: syntaxDiagnostic(source, span, looseComments, error),
            ...(loose ? {} : { tooDeep: true }),
        });
        run = next?.run ?? null;
    }
    const ordered = [...comments.values()].sort((a, b) => a.start - b.start);
    return {
        broken,
        comments: ordered,
        grammarErrors,
        program: programNode(source, body, ordered),
    };
}
