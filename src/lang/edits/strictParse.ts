/**
 * Reading part of a broken statement by itself. The tree of a broken
 * statement is a guess that knows no types, so an edit takes its offsets from
 * the strict parse of the text it changes.
 */
import {
    isTrackStatement,
    outerRange,
    type ShorelineNode,
    type SourceSpan,
    type TrackStatement,
} from '../ast';
import type { PatchDialect } from '../dialect';
import { brokenAt, parseShoreline, type ParseResult } from '../parser';
import { isSameSpan } from '../spans';
import { parseStrictly, type BrokenStatement } from '../statementRecovery';
import { nodesAround } from '../walk';

/** A node, and the parse it belongs to. */
export interface ParsedNode {
    parsed: ParseResult;
    node: ShorelineNode;
}

/** What `parse` gives, or null when what it reads does not parse. */
function orNull<T>(parse: () => T): T | null {
    try {
        return parse();
    } catch (thrown) {
        if (thrown instanceof SyntaxError) {
            return null;
        }
        throw thrown;
    }
}

/**
 * The expression at `span` parsed by itself, at its offsets in `source`, or
 * null when it does not parse.
 */
function parseAlone(
    source: string,
    { end, start }: SourceSpan,
    dialect?: PatchDialect,
): ParseResult | null {
    const text = source.slice(start, end);
    // Inside brackets, braces hold an object and not a block.
    const placed = start === 0 ? text : `${' '.repeat(start - 1)}[${text}]`;
    return orNull(() => ({
        ...parseShoreline(placed, { dialect, recover: false }),
        source,
    }));
}

/** The expression that `text` is, with nothing around it, or null. */
export function expressionOf(
    text: string,
    dialect?: PatchDialect,
): ShorelineNode | null {
    const program = orNull(() => parseStrictly(text, dialect).program);
    const statement = program?.body[0];
    return statement?.type === 'ExpressionStatement' &&
        isSameSpan(statement.expression, { end: text.length, start: 0 })
        ? statement.expression
        : null;
}

/** The `type` node at `span` of `source` parsed by itself, if it is one. */
export function strictNodeAt(
    source: string,
    span: SourceSpan,
    type: string,
    dialect?: PatchDialect,
): ParsedNode | null {
    const parsed = parseAlone(source, span, dialect);
    if (!parsed) {
        return null;
    }
    const around = nodesAround(parsed.program, span, { touching: true });
    const node = around.find(
        (one) => one.node.type === type && isSameSpan(one.node, span),
    )?.node;
    return node ? { node, parsed } : null;
}

/** `node` as the strict parser reads it, or null when it does not parse. */
export function strictNode(
    parsed: ParseResult,
    node: ShorelineNode,
): ParsedNode | null {
    return brokenAt(parsed, node)
        ? strictNodeAt(parsed.source, node, node.type, parsed.dialect)
        : { node, parsed };
}

/** The broken text that holds `track`, or that follows it on its line. */
function brokenTextAt(
    { broken, source }: ParseResult,
    { end, label }: TrackStatement,
): BrokenStatement | undefined {
    return broken.find(
        (text) =>
            label.start < text.end &&
            (text.start <= label.start ||
                (text.start >= end &&
                    source[end - 1] !== ';' &&
                    !source.slice(end, text.start).includes('\n'))),
    );
}

const CLOSING_BRACKET = /[)\]}]/;

/**
 * The whole value of `track` as the strict parser reads it. Where its code
 * does not parse, stray closing brackets after the value are read past. Null
 * when anything else is wrong, since the value may then go on past what
 * parses.
 */
export function strictTrackValue(
    patch: ParseResult,
    track: TrackStatement,
): ParsedNode | null {
    const brokenText = brokenTextAt(patch, track);
    if (!brokenText) {
        return { node: track.body, parsed: patch };
    }
    const { dialect, source } = patch;
    const { start } = track.label;
    // Blanks keep every offset.
    let text = ' '.repeat(start) + source.slice(start, brokenText.end);
    let firstStray = source.length;
    let lastStray = -1;
    while (true) {
        const parsed = parseShoreline(text, { cache: false, dialect });
        const found = parsed.program.body.at(0);
        if (!isTrackStatement(found) || found.label.start !== start) {
            return null;
        }
        const broken = brokenTextAt(parsed, found);
        if (!broken) {
            return outerRange(found.body).end <= firstStray
                ? { node: found.body, parsed: { ...parsed, source } }
                : null;
        }
        const at = broken.diagnostic.start;
        if (at <= lastStray || !CLOSING_BRACKET.test(text[at])) {
            return null;
        }
        firstStray = Math.min(firstStray, at);
        lastStray = at;
        text = `${text.slice(0, at)} ${text.slice(at + 1)}`;
    }
}
