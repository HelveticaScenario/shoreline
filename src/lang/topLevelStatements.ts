import {
    isIdentifier,
    type CallExpression,
    type Expression,
    type ExpressionStatement,
    type Identifier,
    type ShorelineNode,
    type VariableDeclaration,
} from './ast';
import { unwrapAssertions } from './nodeQueries';
import type { ScopeIndex } from './scope';

/** A valid top-level `const name = expr` binding. */
export interface TopLevelConstBinding {
    declaration: VariableDeclaration;
    id: Identifier;
    init: Expression;
    name: string;
}

/**
 * Matches a valid top-level `const` binding: a single named identifier
 * (`const name = expr`), without destructuring or comma lists.
 */
export function topLevelConstBinding(
    node: ShorelineNode,
): TopLevelConstBinding | null {
    if (
        node.type !== 'VariableDeclaration' ||
        node.kind !== 'const' ||
        (node as { declare?: boolean }).declare ||
        node.declarations.length !== 1
    ) {
        return null;
    }
    const [decl] = node.declarations;
    if (!isIdentifier(decl.id) || !decl.init) {
        return null;
    }
    return {
        declaration: node,
        id: decl.id,
        init: decl.init,
        name: decl.id.name,
    };
}

/** A top-level call to a global function or global method. */
export interface TopLevelGlobalCall {
    statement: ExpressionStatement;
    call: CallExpression;
    calleeName: string;
}

/**
 * Matches a top-level call to a global function or global object method
 * (e.g. `$setTempo(120)`, `$setMainGain(5)`, `console.log(...)`). A chain
 * on a call's result (`$saw('c').scope()`) is a general statement.
 * Runtime lowering wraps it in `__sl_in(calleeName, ...)` so any nested modules
 * created inside the call receive deterministic binding-scoped IDs.
 */
export function topLevelGlobalCall(
    node: ShorelineNode,
    scopes: ScopeIndex,
): TopLevelGlobalCall | null {
    if (
        node.type !== 'ExpressionStatement' ||
        node.expression.type !== 'CallExpression'
    ) {
        return null;
    }
    const call = node.expression;
    const parts: string[] = [];
    let cur: ShorelineNode = unwrapAssertions(call.callee);
    while (
        cur.type === 'MemberExpression' &&
        !cur.computed &&
        isIdentifier(cur.property)
    ) {
        parts.unshift(cur.property.name);
        cur = unwrapAssertions(cur.object);
    }
    if (
        !isIdentifier(cur) ||
        scopes.resolve(cur) !== null ||
        (!cur.name.startsWith('$') && cur.name !== 'console')
    ) {
        return null;
    }
    parts.unshift(cur.name);
    return {
        call,
        calleeName: parts.join('.'),
        statement: node,
    };
}
