/** Which parts of a node run when the node does, and in what order. */
import type { ShorelineNode } from './ast';
import {
    followsOptionalLink,
    isFunction,
    isPattern,
    isShortCircuitAssignment,
} from './nodeQueries';
import { walkAst, type AncestorStep } from './walk';

/** Whether the node of `step` may have a value without reading the part. */
export function maySkipValue({ childKey, node }: AncestorStep): boolean {
    switch (node.type) {
        case 'ConditionalExpression':
            return childKey === 'consequent' || childKey === 'alternate';
        case 'LogicalExpression':
            return childKey === 'right';
        case 'AssignmentExpression':
            return childKey === 'right' && isShortCircuitAssignment(node);
        case 'CallExpression':
            return childKey === 'arguments' && followsOptionalLink(node);
        case 'MemberExpression':
            return childKey === 'property' && followsOptionalLink(node);
        default:
            return false;
    }
}

/** The parts of other nodes that do not always run. */
const SKIPPED_KEYS: Readonly<Record<string, readonly string[]>> = {
    AssignmentPattern: ['right'],
    IfStatement: ['consequent', 'alternate'],
    SwitchCase: ['test', 'consequent'],
    TryStatement: ['block', 'handler', 'finalizer'],
};

/** Whether the node of `step` may run without the part. */
export function maySkip(step: AncestorStep): boolean {
    return (
        maySkipValue(step) ||
        (SKIPPED_KEYS[step.node.type] ?? []).includes(step.childKey)
    );
}

/** Whether `child` runs after the code that follows it in `parent`. */
export function runsLate(parent: ShorelineNode, child: ShorelineNode): boolean {
    switch (parent.type) {
        case 'AssignmentExpression':
            return child === parent.left && isPattern(child);
        case 'ForInStatement':
        case 'ForOfStatement':
            return child === parent.left;
        case 'VariableDeclarator':
            return child === parent.id;
        default:
            return false;
    }
}

/** Whether `code` waits or hands out values, outside the functions in it. */
export function suspends(code: ShorelineNode): boolean {
    let found = false;
    walkAst(code, (node) => {
        found ||=
            node.type === 'AwaitExpression' ||
            node.type === 'YieldExpression' ||
            (node.type === 'ForOfStatement' && node.await);
        return !found && !isFunction(node);
    });
    return found;
}
