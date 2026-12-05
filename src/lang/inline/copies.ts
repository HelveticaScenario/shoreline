import {
    isTrackStatement,
    type CallExpression,
    type ShorelineNode,
} from '../ast';
import { CALLBACKS } from '../effects/methods';
import type { PatchFacts } from '../effects/patchFacts';
import { calleeOf, isGlobal, withAssertions } from '../effects/values';
import {
    isClass,
    isFunction,
    literalParts,
    memberName,
    resultsOf,
    unwrapAssertions,
} from '../nodeQueries';
import { isWritten } from '../scopeNames';

const EQUALITY = new Set(['!=', '!==', '==', '===']);

/** Whether evaluating `value` may give an object that nothing else has. */
function isFresh(value: ShorelineNode, facts: PatchFacts): boolean {
    return resultsOf(value).some((node) => {
        if (literalParts(node) || isFunction(node)) {
            return true;
        }
        switch (node.type) {
            case 'CallExpression':
                return !['plain', 'library'].includes(facts.kinds.of(node));
            case 'Literal':
                return !!node.regex;
            case 'MemberExpression':
                return isFresh(node.object, facts) && !isFlat(node.object);
            default:
                return false;
        }
    });
}

/** Whether `value` holds no object that a member of it could give. */
function isFlat(value: ShorelineNode): boolean {
    return !!literalParts(unwrapAssertions(value))?.every(
        (part) =>
            part.type === 'TemplateLiteral' ||
            part.type === 'UnaryExpression' ||
            (part.type === 'Literal' && !part.regex),
    );
}

/** Whether the functions that `call` is given cannot reach what it is on. */
function hidesReceiver(call: CallExpression): boolean {
    return call.arguments.every((arg) => {
        if (!isFunction(arg)) {
            return true;
        }
        const { params } = arg;
        return (
            arg.type === 'ArrowFunctionExpression' &&
            params.length <= 2 &&
            params.every((param) => param.type !== 'RestElement')
        );
    });
}

/** What the function that `call` calls is a member of, or the function. */
function ownerOfCallee(call: ShorelineNode): ShorelineNode {
    const callee = calleeOf(call)!;
    return callee.type === 'MemberExpression' ? callee.object : callee;
}

/** `use` with the casts around it, and the node that holds it. */
function placeOf(
    use: ShorelineNode,
    facts: PatchFacts,
): { outer: ShorelineNode; parent: ShorelineNode | null } {
    const outer = withAssertions(use, facts.scopes);
    return { outer, parent: facts.scopes.parentOf(outer) };
}

/** Whether a use of an object would read the same from a copy of it. */
function readsAsCopy(
    use: ShorelineNode,
    isFlatObject: boolean,
    facts: PatchFacts,
): boolean {
    const { scopes } = facts;
    const { outer, parent } = placeOf(use, facts);
    switch (parent?.type) {
        case 'MemberExpression': {
            if (parent.object !== outer) {
                return true;
            }
            const { outer: member, parent: call } = placeOf(parent, facts);
            if (call?.type === 'CallExpression' && call.callee === member) {
                return (
                    isFlatObject &&
                    facts.isReadingMethod(memberName(parent)) &&
                    hidesReceiver(call)
                );
            }
            return (
                !isWritten(parent, scopes) &&
                (isFlatObject || readsAsCopy(parent, isFlatObject, facts))
            );
        }
        case 'CallExpression': {
            const callee = calleeOf(parent);
            const owner = ownerOfCallee(parent);
            return (
                !!callee &&
                callee !== use &&
                (facts.kinds.of(callee) === 'library' ||
                    facts.kinds.isPureFunction(callee) ||
                    (isGlobal(owner, scopes) && owner.name === 'console'))
            );
        }
        case 'BinaryExpression':
            return !EQUALITY.has(parent.operator);
        case 'SpreadElement':
            return isFlatObject;
        case 'ForInStatement':
        case 'ForOfStatement':
            return parent.right === outer && isFlatObject;
        case 'IfStatement':
        case 'TemplateLiteral':
        case 'UnaryExpression':
            return true;
        default:
            return isTrackStatement(parent);
    }
}

/** Whether a use of a function would do the same with a copy of it. */
function worksAsCopy(use: ShorelineNode, facts: PatchFacts): boolean {
    const { outer, parent } = placeOf(use, facts);
    if (parent?.type !== 'CallExpression') {
        return parent?.type === 'UnaryExpression';
    }
    const callee = calleeOf(parent);
    return (
        parent.callee === outer ||
        (!!callee &&
            (facts.kinds.of(callee) === 'library' ||
                (callee.type === 'MemberExpression' &&
                    CALLBACKS.has(memberName(callee) ?? '') &&
                    facts.isReadingMethod(memberName(callee)))))
    );
}

/**
 * Whether `value` gives a function or a class, which takes the name of the
 * variable it is declared with.
 */
export function givesCode(value: ShorelineNode): boolean {
    const node = unwrapAssertions(value);
    return isFunction(node) || isClass(node);
}

/** Whether `use`, one of many, may have a `value` that no other use shares. */
export function mayBeCopied(
    value: ShorelineNode,
    use: ShorelineNode,
    facts: PatchFacts,
): boolean {
    if (givesCode(value)) {
        return worksAsCopy(use, facts);
    }
    return (
        !isFresh(value, facts) ||
        (!facts.hasHiddenCalls && readsAsCopy(use, isFlat(value), facts))
    );
}

/**
 * Whether `use` of a function or class can read its name or its own code. An
 * object that `new` makes shows the name of what made it.
 */
export function readsNameOrCode(
    use: ShorelineNode,
    facts: PatchFacts,
): boolean {
    const { scopes } = facts;
    const { outer, parent } = placeOf(use, facts);
    return (
        parent?.type === 'TemplateLiteral' ||
        parent?.type === 'BinaryExpression' ||
        (parent?.type === 'MemberExpression' && parent.object === outer) ||
        (parent?.type === 'NewExpression' && parent.callee === outer) ||
        (parent?.type === 'CallExpression' &&
            parent.callee !== outer &&
            isGlobal(ownerOfCallee(parent), scopes) &&
            facts.kinds.of(parent) !== 'library')
    );
}
