import {
    isIdentifier,
    isInlineBindingExpression,
    type CallExpression,
    type ShorelineNode,
} from './ast';
import { writtenArguments } from './edits/nodeLists';
import { propertyName } from './nodeQueries';
import type { ScopeIndex } from './scope';

/**
 * One step from a value into a part of it: an array or tuple element, or an
 * object member.
 */
export type SlotStep = { element: number } | { member: string };

/**
 * Where `node` is among the arguments of a call: the argument itself, or an
 * array element or object member inside it, however deep.
 */
export function slotPath(
    node: ShorelineNode,
    scopes: ScopeIndex,
): { call: CallExpression; index: number; path: SlotStep[] } | null {
    const path: SlotStep[] = [];
    let at = node;
    while (true) {
        const parent = scopes.parentOf(at);
        if (parent?.type === 'CallExpression') {
            const index = writtenArguments(parent).indexOf(at);
            return index < 0 ? null : { call: parent, index, path };
        }
        if (parent?.type === 'ArrayExpression') {
            const index = parent.elements.indexOf(at);
            // A spread before the element leaves its position unknown.
            if (
                parent.elements
                    .slice(0, index)
                    .some((e) => e?.type === 'SpreadElement')
            ) {
                return null;
            }
            path.unshift({ element: index });
            at = parent;
            continue;
        }
        const object =
            parent?.type === 'Property' && parent.value === at
                ? scopes.parentOf(parent)
                : null;
        const key = object && propertyName(parent!);
        if (object?.type !== 'ObjectExpression' || !key) {
            return null;
        }
        path.unshift({ member: key });
        at = object;
    }
}

/** The variable, track label, `:=` name or object key `node` is given to. */
export function givenName(
    node: ShorelineNode,
    scopes: ScopeIndex,
): string | null {
    let current: ShorelineNode = node;
    let parent = scopes.parentOf(current);
    while (
        parent?.type === 'ExpressionStatement' &&
        parent.expression === current
    ) {
        const block = scopes.parentOf(parent);
        if (block?.type !== 'BlockExpression' || block.body.at(-1) !== parent) {
            break;
        }
        current = block;
        parent = scopes.parentOf(current);
    }
    if (!parent) {
        return null;
    }
    if (parent.type === 'TrackStatement') {
        return parent.body === current ? parent.name.value : null;
    }
    if (
        parent.type === 'VariableDeclarator' ||
        isInlineBindingExpression(parent)
    ) {
        return isIdentifier(parent.id) ? parent.id.name : null;
    }
    if (parent.type === 'AssignmentExpression' && parent.right === current) {
        return isIdentifier(parent.left) ? parent.left.name : null;
    }
    return propertyName(parent);
}
