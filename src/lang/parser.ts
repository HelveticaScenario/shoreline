import type {
    Comment,
    LabeledStatement,
    Program,
    ShorelineDiagnostic,
    SourceSpan,
    TrackStatement,
} from './ast';
import type { PatchDialect } from './dialect';
import type { GrammarError } from './lenientPlugin';
import { containsSpan } from './spans';
import {
    parseRecovering,
    parseStrictly,
    type BrokenStatement,
} from './statementRecovery';
import { parseTrackLabel } from './trackLabels';

export type { BrokenStatement };

export interface ParseResult {
    source: string;
    dialect: PatchDialect;
    program: Program;
    comments: Comment[];
    diagnostics: ShorelineDiagnostic[];
    /** In source order; empty when the whole patch parses. */
    broken: readonly BrokenStatement[];
    /** Whether any statement is broken. */
    readonly recovered: boolean;
    grammarErrors: readonly GrammarError[];
}

/** The broken text that `span` is in, if it is in any. */
export function brokenAt(
    { broken }: ParseResult,
    span: SourceSpan,
): BrokenStatement | undefined {
    return broken.find((text) => containsSpan(text, span));
}

/** The track `statement` declares, or null if its label declares none. */
function trackStatement(
    statement: LabeledStatement,
    source: string,
    dialect: PatchDialect,
): TrackStatement | null {
    const { body, label } = statement;
    let value: TrackStatement['body'] | null =
        body.type === 'ExpressionStatement' ? body.expression : null;
    if (
        !value &&
        dialect === 'sl2' &&
        statement.loose &&
        body.type === 'BlockStatement'
    ) {
        value = {
            ...body,
            type: 'BlockExpression',
        };
    }
    if (
        !value ||
        (value.type === 'SequenceExpression' &&
            value.extra?.parenStart === undefined) ||
        // A label is one word, written without escapes.
        source.slice(label.start, label.end) !== label.name
    ) {
        return null;
    }
    const parsed = parseTrackLabel(label.name);
    if ('error' in parsed) {
        return null;
    }
    const nameStart = label.start + parsed.prefixLength;
    const nameEnd = nameStart + parsed.name.length;
    return {
        body: value,
        colonEnd: source.indexOf(':', label.end) + 1,
        end: statement.end,
        label: {
            end: label.end,
            parsed,
            raw: label.name,
            start: label.start,
        },
        loc: statement.loc,
        ...(statement.loose ? { loose: true } : {}),
        name: { end: nameEnd, start: nameStart, value: parsed.name },
        prefix: { end: nameStart, start: label.start },
        range: statement.range,
        start: statement.start,
        suffix:
            nameEnd < label.end ? { end: label.end, start: nameEnd + 1 } : null,
        type: 'TrackStatement',
    };
}

/** Makes a `TrackStatement` of each top-level label that declares a track. */
function promoteTrackStatements(program: Program, source: string): void {
    const dialect: PatchDialect = program.dialect ?? 'sl';
    program.body = program.body.map((statement) =>
        statement.type === 'LabeledStatement'
            ? (trackStatement(statement, source, dialect) ?? statement)
            : statement,
    );
}

export interface ParseShorelineOptions {
    /** Read past statements that do not parse, rather than throw (default: true). */
    recover?: boolean;
    /** Reuse and remember results by source text (default: true). */
    cache?: boolean;
    /** Language dialect (default: `'sl'`). */
    dialect?: PatchDialect;
}

const PARSE_CACHE_LIMIT = 8;
const parseCache = new Map<string, ParseResult>();

function cacheResult(key: string, result: ParseResult): void {
    parseCache.set(key, result);
    if (parseCache.size > PARSE_CACHE_LIMIT) {
        const oldest = parseCache.keys().next().value;
        if (oldest !== undefined) {
            parseCache.delete(oldest);
        }
    }
}

/** Parses a Shoreline patch into Stage 1 AST (ESTree + TypeScript + Shoreline nodes). */
export function parseShoreline(
    source: string,
    options?: ParseShorelineOptions,
): ParseResult {
    const dialect: PatchDialect = options?.dialect ?? 'sl';
    const recover = options?.recover ?? true;
    const cache = recover && (options?.cache ?? true);
    const cacheKey = `${dialect}\0${source}`;
    if (cache) {
        const cached = parseCache.get(cacheKey);
        if (cached) {
            parseCache.delete(cacheKey);
            parseCache.set(cacheKey, cached);
            return cached;
        }
    }

    const { broken, comments, grammarErrors, program } = recover
        ? parseRecovering(source, dialect)
        : parseStrictly(source, dialect);
    promoteTrackStatements(program, source);
    const result: ParseResult = {
        broken,
        comments,
        diagnostics: broken.map(({ diagnostic }) => diagnostic),
        dialect,
        grammarErrors,
        program,
        recovered: broken.length > 0,
        source,
    };
    if (cache) {
        cacheResult(cacheKey, result);
    }
    return result;
}
