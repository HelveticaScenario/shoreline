import { holds, specOf } from './kinds';
import { isLive } from './print';
import type { Syntax } from './syntax';

/** `root` and all in it that is not switched off, parents first. */
export function liveNodes<S extends Syntax>(root: S): S[] {
    const found: S[] = [];
    const visit = (node: S) => {
        found.push(node);
        (Object.values(node.slots).flat() as S[]).filter(isLive).forEach(visit);
    };
    visit(root);
    return found;
}

/** The slots of a node that lack the code they need. */
export const holesOf = ({ kind, slots }: Syntax): string[] =>
    Object.keys(slots).filter(
        (slot) =>
            specOf(kind).slots[slot].arity === 'one' &&
            slots[slot].length === 0,
    );

export const isUnfinished = (node: Syntax): boolean =>
    !holds(node.kind, node.value) || holesOf(node).length > 0;
