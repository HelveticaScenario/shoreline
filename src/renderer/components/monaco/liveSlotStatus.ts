import type { ModuleSchema } from '@modular/core';
import {
    createFacetParamResolver,
    diffSlotFacets,
    LineIndex,
    pairSlots,
    readPatchTree,
    type DirtyFacetKind,
    type DirtySlotFacet,
    type ItemJoint,
    type SourceSpan,
} from '@shoreline/lang';
import type { IRange } from 'monaco-editor';
import type {
    BufferSlotClaims,
    SessionPeer,
} from '../../../shared/sessionTypes';
import {
    facetsAt,
    lastParsed,
    type PlacedMark,
    type PlacedStatement,
} from './keptMarks';
import { dirtyFacetVisuals } from './liveDirtyFacets';
import { visibleRemovedSpans } from './removedFacetSpans';
import { removedSlots } from './removedSlots';

export interface LiveDirtyFacetVisual {
    slotId: string;
    facetId: string;
    kind: DirtyFacetKind;
    label: string;
    /** The dirty code. */
    range: IRange;
    /** The statement it is in, or null for a statement that is not in the text. */
    statement: (Pick<PlacedStatement, 'code'> & { range: IRange }) | null;
    /** The peer who last edited it; null outside a session, or while no one is known to have. */
    ownerPeerId: string | null;
    /** Null when the owner is not in the session. */
    ownerName: string | null;
    isSelf: boolean;
    /** Its owner left the session with the edit unapplied. */
    isOrphaned: boolean;
    message: string;
    /** The code that plays until this is applied; null if there is none. */
    playing: string | null;
    /**
     * For a statement that is not in the text, how many lines are above the
     * place it had there.
     */
    afterLine?: number;
    /** What would join `playing` to the list it was taken out of. */
    joint?: ItemJoint;
}

const NOWHERE: ReadonlyMap<string, number> = new Map();

/** What a statement that nothing plays yet is, as a facet. */
const addedSlot = (slotId: string, span: SourceSpan): DirtySlotFacet => ({
    committedSpan: null,
    committedText: null,
    facetId: slotId,
    facetKey: null,
    kind: 'added',
    label: 'new',
    slotId,
    span,
});

/**
 * The exact in-code spans of unapplied edits in `source` against the patch
 * that plays (mute/solo, patterns, params, slider values, EQ and keyframes,
 * track options, or new slots), with owner peer metadata so the editor
 * outlines what is dirty and who claimed it. Last come the slots that play and
 * are not in `source`.
 *
 * A statement that does not parse is compared as it last did, which its marks
 * tell. Of what differs, it shows what is marked and is not back to what plays.
 */
export function computeLiveBufferVisuals(
    source: string,
    {
        caretLine = null,
        claims,
        marks = [],
        peers = [],
        playing,
        schemas = [],
        selfId,
        shownAt = NOWHERE,
    }: {
        /** The patch that plays. */
        playing: string;
        claims?: BufferSlotClaims;
        peers?: readonly SessionPeer[];
        selfId?: string | null;
        schemas?: readonly ModuleSchema[];
        /** The 1-based line of the caret, if it is in `source`. */
        caretLine?: number | null;
        /** The marks on the screen, where edits have moved them in `source`. */
        marks?: readonly PlacedMark[];
        /**
         * Where slots that are not in `source` are shown, by id, as how many
         * lines are above each.
         */
        shownAt?: ReadonlyMap<string, number>;
    },
): LiveDirtyFacetVisual[] {
    const lines = new LineIndex(source);
    const { kept, slots } = lastParsed(readPatchTree(source).slots, marks);
    const played = readPatchTree(playing).slots;
    // The host names what it claims by the same pairs (`heldParts`).
    const pairs = pairSlots(played, slots);
    const paramResolver =
        schemas.length > 0 ? createFacetParamResolver(schemas) : undefined;
    const visualOf = dirtyFacetVisuals({ claims, lines, peers, selfId });

    const edited = slots.flatMap((slot) => {
        const itsMarks = kept.get(slot);
        if (slot.kind === 'type' || (slot.broken && !itsMarks)) {
            return [];
        }
        const { id: slotId, sourceText: code, span } = slot;
        const committedText = pairs.get(slot)?.sourceText;
        const facets =
            committedText === undefined
                ? [addedSlot(slotId, span)]
                : diffSlotFacets(
                      committedText,
                      code,
                      slotId,
                      span.start,
                      paramResolver,
                  );
        if (itsMarks) {
            return facetsAt(source, facets, itsMarks).map(
                ({ facet, statement }) => visualOf(facet, { statement }),
            );
        }
        const statement = { code, span };
        const removedSpans = visibleRemovedSpans(source, facets);
        return facets.map((facet) =>
            visualOf(
                { ...facet, span: removedSpans.get(facet) ?? facet.span },
                { statement },
            ),
        );
    });
    const running = played.filter(({ kind }) => kind !== 'type');
    const removed = removedSlots(running, {
        caretLine,
        lineIndex: lines,
        pairs,
        shownAt,
        slots,
        source,
    }).map(({ afterLine, facet }) =>
        visualOf(facet, { afterLine, statement: null }),
    );

    return [...edited, ...removed];
}
