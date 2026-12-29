/** Finding the `.track(...)` call in a track's value. */
import type { MemberExpression, ShorelineNode } from '../ast';
import { memberName, unwrapAssertions, unwrapExpression } from '../nodeQueries';
import type { ParsedNode } from './strictParse';

/** The member `e` calls, under casts, as in `x.method(...)` and
 *  `x['method'](...)`. */
function calledMember(e: ShorelineNode): MemberExpression | null {
    const callee =
        e.type === 'CallExpression' ? unwrapAssertions(e.callee) : null;
    return callee?.type === 'MemberExpression' ? callee : null;
}

/** Whether the call `e` may be of a `track` that no edit can reach: a member
 *  whose name is worked out, or one a `:=` names, which runs without the
 *  value it is read off. */
export function mayCallTrack(e: ShorelineNode): boolean {
    const callee =
        e.type === 'CallExpression' ? unwrapAssertions(e.callee) : null;
    const read = callee && unwrapExpression(callee);
    return (
        read?.type === 'MemberExpression' &&
        (read !== callee || memberName(read) === null)
    );
}

/** The expression the `.method(...)` call `e` is made on, or null for any
 *  other expression. */
export function receiverOf(
    e: ShorelineNode,
    method: string,
): ShorelineNode | null {
    const member = calledMember(e);
    return member && memberName(member) === method ? member.object : null;
}

/** A track's `.track(...)` call. */
export interface TrackCall extends ParsedNode {
    /** Whether a `.scope(...)` chains on it. */
    scoped: boolean;
}

/** What `expression` is before any `.scope(...)` chained on it or enclosing block. */
export function unscoped(expression: ShorelineNode): Omit<TrackCall, 'parsed'> {
    let node = unwrapAssertions(expression);
    let scoped = false;
    while (true) {
        const scopedSignal = receiverOf(node, 'scope');
        if (scopedSignal) {
            node = unwrapAssertions(scopedSignal);
            scoped = true;
            continue;
        }
        return { node, scoped };
    }
}

/** The `.track(...)` call `expression` ends with, before any `.scope(...)`. */
export function trackCallOf(
    expression: ShorelineNode,
): Omit<TrackCall, 'parsed'> | null {
    const found = unscoped(expression);
    return receiverOf(found.node, 'track') ? found : null;
}

const CHAINABLE_TYPES = new Set([
    'ArrayExpression',
    'CallExpression',
    'ChainExpression',
    'Identifier',
    'MemberExpression',
    'TaggedTemplateExpression',
]);

/** Whether `.name` can be written straight after `e`. */
export function canChain(e: ShorelineNode): boolean {
    return CHAINABLE_TYPES.has(e.type) || e.extra?.parenStart !== undefined;
}
