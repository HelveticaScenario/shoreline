/**
 * Call Site Span Analyzer
 *
 * Tracks the full source span (start line through end line) of DSL method
 * calls like .scope() and $v.preview() and standalone calls like $slider().
 */
import {
    isIdentifier,
    isNode,
    LineIndex,
    walkAst,
    type ParseResult,
    type ShorelineNode,
} from '@shoreline/lang';
import { callSiteKey, lineColumn, v8CallAnchor } from './astPosition';
import type { CallSiteSpanRegistry } from './sourceAnalysisTypes';

const DSL_METHODS_TO_TRACK = new Set([
    'scope',
    'pianoroll',
    'track',
    'eq',
    'preview',
]);

const DSL_FUNCTIONS_TO_TRACK = new Set([
    '$slider',
    '$btn',
    '$toggleBtn',
    '$eq',
]);

function isTracked(call: ShorelineNode): boolean {
    const callee = call.callee;
    if (!isNode(callee)) {
        return false;
    }
    if (
        callee.type === 'MemberExpression' &&
        callee.computed === false &&
        isIdentifier(callee.property)
    ) {
        return DSL_METHODS_TO_TRACK.has(callee.property.name);
    }
    return isIdentifier(callee) && DSL_FUNCTIONS_TO_TRACK.has(callee.name);
}

/**
 * The start and end lines of every tracked call in `parsed`, keyed in
 * patch-source coordinates so the renderer can look one up directly from a
 * `captureSourceLocation()` result.
 */
export function analyzeCallSiteSpans(
    parsed: ParseResult,
    lines = new LineIndex(parsed.source),
): CallSiteSpanRegistry {
    const callSiteSpans: CallSiteSpanRegistry = new Map();
    walkAst(parsed.program, (node) => {
        if (node.type !== 'CallExpression' || !isTracked(node)) {
            return;
        }
        const anchor = v8CallAnchor(node);
        callSiteSpans.set(callSiteKey(lines, anchor), {
            endLine: lineColumn(lines, Math.max(node.start, node.end - 1)).line,
            startLine: lineColumn(lines, anchor).line,
        });
    });
    return callSiteSpans;
}
