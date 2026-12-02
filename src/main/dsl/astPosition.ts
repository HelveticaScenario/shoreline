/**
 * Positions in patch source as V8 reports them for the running patch, so a
 * node found in the AST can be matched to the call site a factory captures
 * with `captureSourceLocation()`.
 */
import { isNode, LineIndex, type ShorelineNode } from '@shoreline/lang';
import { FIRST_LINE_COLUMN_OFFSET } from '../../shared/dsl/spanTypes';

/** 1-based line and column of `pos`. */
export function lineColumn(
    lines: LineIndex,
    pos: number,
): { line: number; column: number } {
    const { line, character } = lines.positionAt(pos);
    return { column: character + 1, line: line + 1 };
}

/** Where V8 places a call: at the method name for `a.b(...)`, at the start
 *  of the call otherwise. */
export function v8CallAnchor(call: ShorelineNode): number {
    const callee = call.callee;
    if (
        isNode(callee) &&
        callee.type === 'MemberExpression' &&
        callee.computed === false &&
        isNode(callee.property)
    ) {
        return callee.property.start;
    }
    return call.start;
}

/**
 * The `line:column` `captureSourceLocation()` reports for code at `pos`: patch
 * lines, with line 1's columns shifted by FIRST_LINE_COLUMN_OFFSET, since the
 * executor runs that line indented.
 */
export function callSiteKey(
    lines: LineIndex,
    pos: number,
): `${number}:${number}` {
    const { line, column } = lineColumn(lines, pos);
    const shift = line === 1 ? FIRST_LINE_COLUMN_OFFSET : 0;
    return `${line}:${column + shift}`;
}
