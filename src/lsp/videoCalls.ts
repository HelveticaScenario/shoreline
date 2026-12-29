import {
    isIdentifier,
    isGlobal,
    memberName,
    rootOf,
    unwrapAssertions,
    type CallExpression,
    type ScopeIndex,
    type ShorelineNode,
} from '@shoreline/lang';

/** Whether `node` calls `$v.<name>`, also through a constant that holds `$v`. */
export function isVideoCall(
    node: ShorelineNode,
    name: string,
    scopes: ScopeIndex,
): node is CallExpression {
    if (node.type !== 'CallExpression') {
        return false;
    }
    const callee = unwrapAssertions(node.callee);
    if (callee.type !== 'MemberExpression' || memberName(callee) !== name) {
        return false;
    }
    const object = unwrapAssertions(callee.object);
    const root = rootOf(object, scopes);
    return isIdentifier(object) && isGlobal(root, scopes) && root.name === '$v';
}
