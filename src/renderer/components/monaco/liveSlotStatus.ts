import type { ModuleSchema } from '@modular/core';
import {
    createFacetParamResolver,
    diffSlotFacets,
    LineIndex,
    pairSlots,
    readPatchTree,
    type DirtyFacetKind,
    type ItemJoint,
    type SourceSpan,
} from '@shoreline/lang';
import type { IRange } from 'monaco-editor';
import type {
    BufferSlotClaims,
    SessionPeer,
} from '../../../shared/sessionTypes';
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
    statement: IRange | null;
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

interface LiveBufferVisuals {
    dirtyFacets: LiveDirtyFacetVisual[];
    /** The text that does not parse, which hides what is edited in it. */
    broken: SourceSpan[];
}

const NOWHERE: ReadonlyMap<string, number> = new Map();

/**
 * The exact in-code spans of unapplied edits in `source` against the patch
 * that plays (mute/solo, patterns, params, slider values, EQ and keyframes,
 * track options, or new slots), with owner peer metadata so the editor
 * outlines what is dirty and who claimed it. Last come the slots that play and
 * are not in `source`.
 */
export function computeLiveBufferVisuals(
    source: string,
    {
        caretLine = null,
        claims,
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
        /**
         * Where slots that are not in `source` are shown, by id, as how many
         * lines are above each.
         */
        shownAt?: ReadonlyMap<string, number>;
    },
): LiveBufferVisuals {
    const { slots } = readPatchTree(source);
    const played = readPatchTree(playing).slots;
    // The host names what it claims by the same pairs (`ownersOf`).
    const pairs = pairSlots(played, slots);
    const lines = new LineIndex(source);
    const paramResolver =
        schemas.length > 0 ? createFacetParamResolver(schemas) : undefined;
    const visualOf = dirtyFacetVisuals({ claims, lines, peers, selfId });

    const edited = slots.flatMap((slot) => {
        if (slot.kind === 'type' || slot.broken) {
            return [];
        }
        const { id: slotId, sourceText, span: statement } = slot;
        const committedText = pairs.get(slot)?.sourceText;
        if (committedText === undefined) {
            const added = {
                committedSpan: null,
                committedText: null,
                facetId: slotId,
                kind: 'added' as const,
                label: 'new',
                slotId,
                span: statement,
            };
            return [visualOf(added, { statement })];
        }
        const facets = diffSlotFacets(
            committedText,
            sourceText,
            slotId,
            statement.start,
            paramResolver,
        );
        const removedSpans = visibleRemovedSpans(source, facets);
        return facets.map((facet) => {
            const span = removedSpans.get(facet) ?? facet.span;
            return visualOf({ ...facet, span }, { statement });
        });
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

    return {
        broken: slots.flatMap(({ broken, span }) => (broken ? [span] : [])),
        dirtyFacets: [...edited, ...removed],
    };
}
