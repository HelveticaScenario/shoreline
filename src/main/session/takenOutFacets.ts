import { facetsConflict } from '@shoreline/lang';
import {
    isSameFacet,
    unnumbered,
    type PendingFacet,
    type PendingFacets,
} from './pendingFacets';

/** A pending facet as it was before another performer's edit changed it. */
interface TakenFacet extends PendingFacet {
    /** Whether the code is all gone, so that it can come back. */
    isGone: boolean;
    /** For a module put in another's place, the ID of that one's removal. */
    readonly replaced?: string;
}

/**
 * Pending facets that went with code `by` took out while they were another
 * performer's. They are theirs again if `by` puts the same code back, as
 * cutting and pasting a module does.
 */
export interface TakenOut {
    readonly by: string;
    readonly facets: Map<string, TakenFacet>;
}

const kindOf = ({ state }: PendingFacet) => state.split('\0', 1)[0];
const textOf = ({ state }: PendingFacet) =>
    state.slice(state.indexOf('\0') + 1);

/** Whether the facet is a whole module, which backspacing takes out bit by bit. */
const isStep = (facet: PendingFacet) => /^\.[A-Za-z_$]/.test(textOf(facet));

/** Whether `pending` lacks the code of `gone`, or has a copy in its stead. */
function isGoneFrom(
    pending: PendingFacets,
    id: string,
    gone: PendingFacet,
): boolean {
    const facet = pending.get(id);
    return (
        !facet ||
        kindOf(facet) === 'removed' ||
        (isStep(gone) &&
            kindOf(facet) !== kindOf(gone) &&
            textOf(facet) === textOf(gone))
    );
}

/**
 * What `author` took out of a slot, or began to, by turning its facets `old`
 * into `next`; null for nothing. A value put back to what plays was not taken
 * out.
 */
export function takenOutBy(
    author: string,
    old: PendingFacets,
    next: PendingFacets,
): TakenOut | null {
    const fresh = [...next].filter(([id]) => !old.has(id));
    const removed = fresh.filter(([, f]) => kindOf(f) === 'removed');
    const facets = new Map<string, TakenFacet>();
    for (const [id, facet] of old) {
        if (facet.owner === author || kindOf(facet) === 'removed') {
            continue;
        }
        const isGone = isGoneFrom(next, id, facet);
        const isTaken = isStep(facet)
            ? isGone || next.get(id)?.state !== facet.state
            : isGone &&
              (removed.length > 0 ||
                  fresh.some(([other]) => facetsConflict(id, other)));
        if (isTaken) {
            const isReplacement =
                isStep(facet) &&
                kindOf(facet) === 'modified' &&
                removed.length === 1;
            facets.set(id, {
                ...facet,
                isGone,
                replaced: isReplacement ? removed[0][0] : undefined,
            });
        }
    }
    return facets.size > 0 ? { by: author, facets } : null;
}

/** Marks what has gone from `pending` since an edit began to take it out. */
export function noteGone(
    takenOut: readonly TakenOut[],
    pending: PendingFacets,
): void {
    for (const { facets } of takenOut) {
        for (const [id, facet] of facets) {
            facet.isGone ||= isGoneFrom(pending, id, facet);
        }
    }
}

/**
 * `pending` with every facet its present owner took out and put back given to
 * the owner it had, which ends the record of it in `takenOut`.
 */
export function withPutBack(
    pending: PendingFacets,
    takenOut: readonly TakenOut[],
): PendingFacets {
    const out = new Map(pending);
    for (const { by, facets } of takenOut) {
        for (const [goneId, gone] of facets) {
            const back = [...out].find(
                ([id, facet]) =>
                    gone.isGone &&
                    facet.owner === by &&
                    isPutBack(goneId, gone, id, facet),
            );
            if (!back) {
                continue;
            }
            const [id, facet] = back;
            out.set(id, { ...facet, owner: gone.owner });
            const replaced = out.get(gone.replaced ?? '');
            if (gone.replaced && replaced?.owner === by) {
                out.set(gone.replaced, { ...replaced, owner: gone.owner });
            }
            facets.delete(goneId);
        }
    }
    return out;
}

function isPutBack(
    goneId: string,
    gone: PendingFacet,
    id: string,
    facet: PendingFacet,
): boolean {
    if (gone.order || facet.order) {
        return goneId === id && isSameFacet(gone, facet);
    }
    if (unnumbered(goneId) !== unnumbered(id)) {
        return false;
    }
    // A replacement that moves counts as added.
    return isStep(gone)
        ? textOf(gone) === textOf(facet)
        : gone.state === facet.state;
}
