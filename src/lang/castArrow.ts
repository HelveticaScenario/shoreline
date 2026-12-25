import { isNode } from './ast';
import type { BaseNode } from './nodeBase';

/** `source` with each of its comments replaced by as many spaces. */
export function blankComments(
    source: string,
    comments: readonly { end: number; start: number }[],
): string {
    let code = source;
    for (const { end, start } of comments) {
        code = code.slice(0, start) + ' '.repeat(end - start) + code.slice(end);
    }
    return code;
}

/**
 * Whether `node`, which parses as an arrow function with type parameters, is
 * the cast `<T>(x => x)` of one without. `code` holds no comments.
 */
export function isCastArrow(node: BaseNode, code: string): boolean {
    if (
        !isNode(node) ||
        node.type !== 'ArrowFunctionExpression' ||
        !node.typeParameters
    ) {
        return false;
    }
    if (node.async && code.startsWith('<', node.start)) {
        return true;
    }
    const [first] = node.params;
    return (
        /^\s*\(\s*\(/.test(code.slice(node.typeParameters.end)) ||
        (first?.type === 'Identifier' && /^\s*=>/.test(code.slice(first.end)))
    );
}
