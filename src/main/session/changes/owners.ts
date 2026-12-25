import {
    type FacetParamResolver,
    makeFacetId,
    pairSlots,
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
    const pairs = pairSlots(played.slots, live.slots);
    for (const slot of live.slots) {
        const was = pairs.get(slot);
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
            const owner = holder(each.now, each.played);
            each.facetIds.forEach((id) => own(id, owner));
        }
    }
    for (const slot of played.slots) {
        if (!pairs.has(slot) && slot.kind !== 'type') {
            own(makeFacetId(slot.id, 'delete'), holder(null, slot.span));
        }
    }
    const broken = live.slots.filter((slot) => slot.broken);
    if (broken.length > 0) {
        for (const owner of lately) {
            const theirs = readPatch(
                updateOf(state, (change) => change.owner === owner),
            ).tree;
            const inTheirs = pairSlots(theirs.slots, live.slots);
            const inPlayed = pairSlots(played.slots, theirs.slots);
            for (const slot of broken) {
                const their = inTheirs.get(slot);
                if (!their) {
                    continue;
                }
                const was = inPlayed.get(their);
                if (their.broken || !was) {
                    own(slot.id, owner);
                    continue;
                }
                const named = { ...their, id: slot.id };
                for (const { facetIds } of differencesIn(
                    was,
                    named,
                    paramResolver,
                )) {
                    facetIds.forEach((id) => own(id, owner));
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
