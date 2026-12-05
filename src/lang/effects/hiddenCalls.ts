import { type ShorelineNode } from '../ast';
import { keyName, memberName } from '../nodeQueries';

/** Names that let a patch run code of its own where none is written. */
const HIDDEN_CALL_NAMES = new Set([
    '__defineGetter__',
    '__defineSetter__',
    '__proto__',
    'asyncIterator',
    'create',
    'defineProperties',
    'defineProperty',
    'eval',
    'Function',
    'getPrototypeOf',
    'hasInstance',
    'isConcatSpreadable',
    'iterator',
    'prototype',
    'Proxy',
    'Reflect',
    'setPrototypeOf',
    'species',
    'Symbol',
    'toPrimitive',
]);

/** Members that run where none is called, once a patch gives them a value. */
const HIDDEN_CALL_MEMBERS = new Set([
    'get',
    'set',
    'toJSON',
    'toLocaleString',
    'toString',
    'valueOf',
]);

/**
 * Whether `node` makes code of the patch run where no call is written: when a
 * member is read, a value is turned into text or a number, or a list is read.
 */
export function makesHiddenCalls(node: ShorelineNode): boolean {
    switch (node.type) {
        case 'AssignmentExpression':
            return (
                node.left.type === 'MemberExpression' &&
                HIDDEN_CALL_MEMBERS.has(memberName(node.left) ?? '')
            );
        case 'Identifier':
            return HIDDEN_CALL_NAMES.has(node.name);
        case 'Literal':
            return HIDDEN_CALL_NAMES.has(String(node.value));
        case 'MethodDefinition':
        case 'Property':
        case 'PropertyDefinition':
            return (
                ('kind' in node &&
                    (node.kind === 'get' || node.kind === 'set')) ||
                HIDDEN_CALL_MEMBERS.has(keyName(node.key, node.computed) ?? '')
            );
        default:
            return false;
    }
}
