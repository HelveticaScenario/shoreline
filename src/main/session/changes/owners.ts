import {
    type FacetParamResolver,
    makeFacetId,
    type SourceSpan,
} from '@shoreline/lang';
import { type State, textOf, updateOf } from './changes';
import { differencesIn, readPatch } from './patches';
import { placesOf } from './places';

/**
 * Who holds each slot and facet of the text that does not play, by its id.
 * Where the text does not parse, each performer's are told from their own
 * update. `lately` has every performer who edited, the latest last.
 */
export function ownersOf(
    state: State,
    lately: readonly string[],
    paramResolver: FacetParamResolver | undefined,
): Map<string, string> {
    const played = readPatch(state.playing).tree;
    const live = readPatch(textOf(state)).tree;
    const owners = new Map<string, string>();
    const own = (id: string, owner: string | null) => {
        if (owner !== null) {
            owners.set(id, owner);
        }
    };
    const holder = holderIn(state, lately);
    for (const slot of live.slots) {
        const was = played.byId.get(slot.id);
        if (slot.broken) {
            continue;
        }
        if (!was) {
            if (slot.kind !== 'type') {
                own(slot.id, holder(slot.span, null));
            }
            continue;
        }
        for (const each of differencesIn(was, slot, paramResolver)) {
            own(each.facetId, holder(each.now, each.played));
        }
    }
    const isBroken = new Set(
        live.slots.flatMap(({ broken, id }) => (broken ? [id] : [])),
    );
    for (const { id, kind, span } of played.slots) {
        if (!live.byId.has(id) && kind !== 'type') {
            own(makeFacetId(id, 'delete'), holder(null, span));
        }
    }
    if (isBroken.size > 0) {
        for (const owner of lately) {
            const theirs = readPatch(
                updateOf(state, (change) => change.owner === owner),
            ).tree;
            for (const slot of theirs.slots.filter(({ id }) =>
                isBroken.has(id),
            )) {
                const was = played.byId.get(slot.id);
                if (slot.broken || !was) {
                    own(slot.id, owner);
                } else {
                    for (const { facetId } of differencesIn(
                        was,
                        slot,
                        paramResolver,
                    )) {
                        own(facetId, owner);
                    }
                }
            }
        }
    }
    return owners;
}

/** Tells who holds the change at a place, or the latest of those who do. */
function holderIn({ changes }: State, lately: readonly string[]) {
    const places = placesOf(changes);
    return (now: SourceSpan | null, was: SourceSpan | null): string | null => {
        const isIn = places.filter((place) => meets(now, place));
        const found =
            isIn.length > 0
                ? isIn
                : places.filter(({ change: { from, to } }) =>
                      meets(was, { end: to, start: from }),
                  );
        return (
            lately.findLast((each) =>
                found.some(({ change }) => change.owner === each),
            ) ?? null
        );
    };
}

const meets = (place: SourceSpan | null, change: SourceSpan) =>
    place !== null &&
    (change.start === change.end
        ? place.start < change.start && change.start < place.end
        : place.start < change.end && change.start < place.end);
