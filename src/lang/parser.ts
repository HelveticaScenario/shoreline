import type { Options } from 'acorn';
import { StrictShorelineParser } from './acornPlugin';
import type {
    Comment,
    Expression,
    Identifier,
    ParseResult,
    Program,
    ShorelineDiagnostic,
    Statement,
    TrackStatement,
    TrackSuffix,
} from './ast';
import { parseLooseFallback } from './looseRecovery';
import { parseTrackLabel } from './trackLabels';

/** Promotes valid top-level labelled expressions into `TrackStatement` AST nodes. */
function promoteTrackStatements(program: Program, source: string): void {
    program.body = program.body.map((stmt): Statement => {
        if (stmt.type !== 'LabeledStatement') {
            return stmt;
        }
        const labelNode = stmt.label as Identifier | undefined;
        const bodyStmt = stmt.body as Statement | undefined;
        if (
            !labelNode ||
            labelNode.type !== 'Identifier' ||
            !bodyStmt ||
            bodyStmt.type !== 'ExpressionStatement'
        ) {
            return stmt;
        }
        const expr = bodyStmt.expression as Expression | undefined;
        if (!expr || expr.type === 'SequenceExpression') {
            return stmt;
        }
        const parsed = parseTrackLabel(labelNode.name);
        if ('error' in parsed) {
            return stmt;
        }

        const labelStart = labelNode.start;
        const labelEnd = labelNode.end;
        const colonIdx = source.indexOf(':', labelEnd);
        const colonEnd = colonIdx !== -1 ? colonIdx + 1 : labelEnd + 1;
        const nameStart = labelStart + parsed.prefixLength;
        const nameEnd = nameStart + parsed.name.length;

        let suffix: TrackSuffix | null = null;
        if (parsed.dollarStart !== -1) {
            const dollarAbs = labelStart + parsed.dollarStart;
            if (parsed.group !== null) {
                suffix = {
                    dollarStart: dollarAbs,
                    end: labelEnd,
                    kind: 'group',
                    start: dollarAbs + 1,
                    value: parsed.group,
                };
            } else {
                suffix = {
                    channel: parsed.channel,
                    dollarStart: dollarAbs,
                    end: labelEnd,
                    kind: parsed.mono ? 'mono' : 'stereo',
                    start: dollarAbs + 1,
                    value: source.slice(dollarAbs + 1, labelEnd),
                };
            }
        }

        const trackStmt: TrackStatement = {
            body: expr,
            colonEnd,
            end: stmt.end,
            label: {
                end: labelEnd,
                raw: labelNode.name,
                start: labelStart,
            },
            loc: stmt.loc,
            name: {
                displayName: parsed.displayName,
                end: nameEnd,
                start: nameStart,
                value: parsed.name,
            },
            prefix: {
                end: nameStart,
                muted: parsed.state.mute,
                soloed: parsed.state.solo,
                start: labelStart,
            },
            range: stmt.range,
            start: stmt.start,
            suffix,
            type: 'TrackStatement',
        };
        return trackStmt as unknown as Statement;
    });
}

export interface ParseShorelineOptions {
    /** Allow fallback to `acorn-loose` when strict parsing throws (default: true). */
    recover?: boolean;
}

const PARSE_CACHE_LIMIT = 8;
const parseCache = new Map<string, ParseResult>();

function cacheResult(source: string, result: ParseResult): void {
    parseCache.set(source, result);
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
    const recover = options?.recover ?? true;
    if (recover) {
        const cached = parseCache.get(source);
        if (cached) {
            parseCache.delete(source);
            parseCache.set(source, cached);
            return cached;
        }
    }

    const comments: Comment[] = [];
    const acornOptions: Options = {
        allowAwaitOutsideFunction: false,
        allowHashBang: false,
        allowImportExportEverywhere: false,
        allowReturnOutsideFunction: false,
        ecmaVersion: 'latest',
        locations: true,
        onComment: (block, text, start, end, startLoc, endLoc) => {
            comments.push({
                end,
                loc:
                    startLoc && endLoc
                        ? { end: endLoc, start: startLoc }
                        : undefined,
                range: [start, end],
                start,
                type: block ? 'Block' : 'Line',
                value: text,
            });
        },
        ranges: true,
        sourceType: 'module',
    };

    try {
        const program = StrictShorelineParser.parse(
            source,
            acornOptions,
        ) as unknown as Program;
        program.comments = comments;
        promoteTrackStatements(program, source);
        const result: ParseResult = {
            comments,
            diagnostics: [],
            program,
            recovered: false,
            source,
        };
        if (recover) {
            cacheResult(source, result);
        }
        return result;
    } catch (error) {
        if (!recover) {
            throw error;
        }
        const err = error as SyntaxError & {
            pos?: number;
            raisedAt?: number;
        };
        const pos = Math.max(0, Math.min(err.pos ?? 0, source.length));
        const end = Math.max(
            pos,
            Math.min(err.raisedAt ?? pos + 1, source.length),
        );
        const diagnostic: ShorelineDiagnostic = {
            code: 'SL1000',
            end: end === pos && pos < source.length ? pos + 1 : end,
            kind: 'syntax',
            message: err.message.replace(/\s*\(\d+:\d+\)$/, ''),
            severity: 'error',
            start: pos,
        };

        const loose = parseLooseFallback(source);
        promoteTrackStatements(loose.program, source);
        const result: ParseResult = {
            comments: loose.comments,
            diagnostics: [diagnostic],
            program: loose.program,
            recovered: true,
            source,
        };
        cacheResult(source, result);
        return result;
    }
}
