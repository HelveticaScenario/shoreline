import {
    type FacetParamResolver,
    makeFacetId,
    pairSlots,
    type SourceSpan,
} from '@shoreline/lang';
import { type Change, type State, type TextEdit, textOf } from './changes';
import { differencesIn, readPatch } from './patches';
import { meets, type Place, placesOf } from './places';

/** A part of the text that does not play, and who holds it. */
export interface HeldPart {
    /** The slot or facets it is. */
    readonly ids: readonly string[];
    readonly owner: string;
    readonly slotId: string;
    /** Where it is, or null if it is gone from the text. */
    readonly span: SourceSpan | null;
}

/**
 * Who holds each slot and facet of the text that does not play. `lately` has
 * every performer who edited, the latest last. A statement that does not parse
 * has the parts it had when it last did: those of `before` that are in it. One
 * that nobody has changed since is its holder's while they hold any of the
 * statement.
 */
export function heldParts(
    state: State,
    lately: readonly string[],
    paramResolver: FacetParamResolver | undefined,
    before: readonly HeldPart[],
): HeldPart[] {
    const played = readPatch(state.playing).tree;
    const live = readPatch(textOf(state)).tree;
    const held: HeldPart[] = [];
    const own = (part: Omit<HeldPart, 'owner'>, owner: string | null) => {
        if (owner !== null) {
            held.push({ ...part, owner });
        }
    };
    const { holder, still } = holdersIn(state.changes, lately);
    const pairs = pairSlots(played.slots, live.slots);
    for (const slot of live.slots) {
        const { id: slotId, span } = slot;
        const was = pairs.get(slot);
        if (slot.broken || !was) {
            if (slot.kind !== 'type') {
                own({ ids: [slotId], slotId, span }, holder(span, null));
            }
            for (const part of slot.broken ? before : []) {
                const isIn = part.span
                    ? span.start <= part.span.start && part.span.end <= span.end
                    : part.slotId === slotId;
                if (isIn && !part.ids.includes(part.slotId)) {
                    own(part, still(part, span));
                }
            }
            continue;
        }
        const { differences } = differencesIn(was, slot, paramResolver);
        for (const each of differences.filter(({ isNothing }) => !isNothing)) {
            own(
                { ids: each.facetIds, slotId, span: each.now },
                holder(each.now, each.played),
            );
        }
    }
    for (const { id: slotId, kind, span } of played.slots.filter(
        (slot) => !pairs.has(slot),
    )) {
        if (kind !== 'type') {
            own(
                { ids: [makeFacetId(slotId, 'delete')], slotId, span: null },
                holder(null, span),
            );
        }
    }
    return held;
}

/** `parts` once `edit` is made. */
export const movedParts = (
    parts: readonly HeldPart[],
    { end, start, text }: TextEdit,
): HeldPart[] => {
    const by = text.length - (end - start);
    return parts.map(({ span, ...part }) => ({
        ...part,
        span: span && {
            end: start < span.end ? Math.max(end, span.end) + by : span.end,
            start:
                end <= span.start
                    ? span.start + by
                    : Math.min(start, span.start),
        },
    }));
};

/** Tells who holds each part of the text that differs from what plays. */
function holdersIn(changes: readonly Change[], lately: readonly string[]) {
    const seen = placesOf(changes).filter(({ change }) =>
        lately.includes(change.owner),
    );
    const played = seen.map(({ change }) => ({
        change,
        end: change.to,
        start: change.from,
    }));
    /** Whoever holds a change in `span`, or the latest of those who do. */
    const inside = (span: SourceSpan | null, places: readonly At[] = seen) =>
        lately.findLast((each) =>
            places.some(
                (place) => place.change.owner === each && meets(span, place),
            ),
        ) ?? null;
    const beside = (span: SourceSpan | null, places: readonly At[]) =>
        span &&
        (places.findLast(({ end }) => end === span.start) ??
            places.find(({ start }) => start === span.end));
    return {
        /**
         * Who holds what is at `now` and plays at `was`. Where no change is in
         * it, one beside it makes it what it is, as the `//` that comments a
         * line out does: the nearest before it, or else the one after it.
         */
        holder: (now: SourceSpan | null, was: SourceSpan | null) => {
            const by =
                inside(now) ??
                inside(was, played) ??
                (beside(now, seen) ?? beside(was, played))?.change.owner;
            return by ?? null;
        },
        /** Who holds a part of `statement`, which `owner` last held. */
        still: (
            { owner, span }: HeldPart,
            statement: SourceSpan,
        ): string | null => {
            const isHeld = seen.some(
                ({ change, end, start }) =>
                    change.owner === owner &&
                    start <= statement.end &&
                    statement.start <= end,
            );
            return inside(span) ?? (isHeld ? owner : null);
        },
    };
}

/** A change, by where it is in one of the texts. */
type At = SourceSpan & Pick<Place, 'change'>;
