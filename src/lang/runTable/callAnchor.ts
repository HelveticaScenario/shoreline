import { isIdentifier, type ShorelineNode } from '../ast';
import type { CallExpression, Identifier } from '../estreeNodes';

/** Whether a parenthesis around `node` can move when the patch is compiled. */
function inParens(node: ShorelineNode): boolean {
    return node.extra?.parenStart !== undefined;
}

/** The name `call` is made by: a name that stands alone, or a method's. */
export function calledName({ callee }: CallExpression): Identifier | null {
    const name =
        callee.type === 'MemberExpression' && !callee.computed
            ? callee.property
            : callee;
    return isIdentifier(name) ? name : null;
}

/**
 * Where V8 says `call` is: at the method name of `a.b()`, the callee of `f()`,
 * the template of a tagged template, or the `new` keyword. Null for a call
 * written any other way, such as `a[b]()` or `f?.()`.
 */
export function callAnchor(call: ShorelineNode): number | null {
    if (call.type === 'NewExpression') {
        return call.start;
    }
    if (call.type === 'TaggedTemplateExpression') {
        return call.quasi.start;
    }
    if (
        call.type !== 'CallExpression' ||
        call.optional ||
        inParens(call.callee)
    ) {
        return null;
    }
    return calledName(call)?.start ?? null;
}
