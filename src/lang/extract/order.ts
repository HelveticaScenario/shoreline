import { outerRange, type ShorelineNode } from '../ast';
import { evaluate, type Effect, type Evaluation } from '../effects/effects';
import type { PatchFacts } from '../effects/patchFacts';
import { ValueKinds } from '../effects/valueKinds';
import type { Binding } from '../scope';
import { containsSpan } from '../spans';
import { isFunction } from '../nodeQueries';
import { forEachChildNode } from '../walk';
import type { Place } from './place';

/** What runs before `value` as `around` runs. */
function partsBefore(
    around: ShorelineNode,
    value: ShorelineNode,
): ShorelineNode[] {
    const before: ShorelineNode[] = [];
    forEachChildNode(around, (child, key) => {
        if (child === value) {
            return;
        }
        if (containsSpan(outerRange(child), value)) {
            // What a pattern takes apart is worked out before its names.
            const taken =
                around.type === 'VariableDeclarator' && key === 'id'
                    ? around.init
                    : child.type.endsWith('Pattern') &&
                        key === 'left' &&
                        'right' in around
                      ? around.right
                      : null;
            before.push(
                ...(taken ? [taken] : []),
                ...partsBefore(child, value),
            );
        } else if (child.end <= value.start) {
            before.push(child);
        }
    });
    return before;
}

const CHANGES: readonly Effect[] = ['binds', 'changes'];
const READS: readonly Effect[] = [...CHANGES, 'members', 'names'];
const RUNS: readonly Effect[] = [...READS, 'leaves', 'runs'];

const does = ({ effects }: Evaluation, any: readonly Effect[]): boolean =>
    any.some((effect) => effects.has(effect));

/**
 * Whether the patch does the same when `value` runs at `place`, before the
 * code around it, as where it is. `isPlainName` tells which names hold a
 * string, a number, a boolean, null or undefined.
 */
export function canRunAt(
    place: Place,
    value: ShorelineNode,
    facts: PatchFacts,
    isPlainName: (binding: Binding) => boolean,
): boolean {
    const kinds = new ValueKinds(facts, isPlainName);
    const own = evaluate([value], facts, kinds, place.node);
    // What a function reads counts as read where the function is made.
    const reads =
        does(own, READS) ||
        (isFunction(value) &&
            facts
                .usedIn(value)
                .some((name) => facts.changes(facts.scopes.resolve(name)!)));
    if (place.conditional) {
        return (
            !reads &&
            !does(own, RUNS) &&
            !(place.perInstance && own.effects.has('creates'))
        );
    }
    if (!reads) {
        return true;
    }
    const before = evaluate(partsBefore(place.node, value), facts, kinds);
    return (
        !does(before, CHANGES) && !(does(own, CHANGES) && does(before, READS))
    );
}
