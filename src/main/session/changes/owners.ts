import {
    diffSlotFacets,
    type FacetParamResolver,
    makeFacetId,
    type SourceSpan,
} from '@shoreline/lang';
import { growth, type State, textOf, updateOf } from './changes';
import { readPatch } from './patches';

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
        for (const { committedSpan, facetId, kind, span } of diffSlotFacets(
            was.sourceText,
            slot.sourceText,
            slot.id,
            slot.span.start,
            paramResolver,
        )) {
            const { start } = was.span;
            own(
                facetId,
                holder(
                    kind === 'removed' ? null : span,
                    committedSpan && {
                        end: committedSpan.end + start,
                        start: committedSpan.start + start,
                    },
                ),
            );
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
                    for (const { facetId } of diffSlotFacets(
                        was.sourceText,
                        slot.sourceText,
                        slot.id,
                        slot.span.start,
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
    let shift = 0;
    const places = changes.map((change) => {
        const start = change.from + shift;
        shift += growth([change]);
        return {
            live: { end: start + change.text.length, start },
            owner: change.owner,
            played: { end: change.to, start: change.from },
        };
    });
    return (now: SourceSpan | null, was: SourceSpan | null): string | null => {
        const isIn = places.filter(({ live }) => meets(now, live));
        const found =
            isIn.length > 0
                ? isIn
                : places.filter(({ played }) => meets(was, played));
        return (
            lately.findLast((each) =>
                found.some(({ owner }) => owner === each),
            ) ?? null
        );
    };
}

const meets = (place: SourceSpan | null, change: SourceSpan) =>
    place !== null &&
    (change.start === change.end
        ? place.start < change.start && change.start < place.end
        : place.start < change.end && change.start < place.end);
