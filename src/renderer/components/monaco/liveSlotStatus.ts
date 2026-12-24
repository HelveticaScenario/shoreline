import type { ModuleSchema } from '@modular/core';
import {
    buildPatchDocumentTree,
    createFacetParamResolver,
    diffSlotFacets,
    LineIndex,
    parseShoreline,
    type DirtyFacetKind,
    type ItemJoint,
} from '@shoreline/lang';
import type {
    BufferSlotClaims,
    SessionPeer,
} from '../../../shared/sessionTypes';
import { createDirtyFacetPusher } from './liveDirtyFacets';
import { visibleRemovedSpans } from './removedFacetSpans';
import { removedSlots } from './removedSlots';

export interface LiveDirtyFacetVisual {
    slotId: string;
    facetId: string;
    kind: DirtyFacetKind;
    label: string;
    /** 1-based start line of the dirty code span. */
    startLine: number;
    /** 1-based start column of the dirty code span. */
    startColumn: number;
    /** 1-based end line of the dirty code span. */
    endLine: number;
    /** 1-based end column of the dirty code span. */
    endColumn: number;
    /** The peer who last edited it in a multiplayer session; null if solo / unclaimed. */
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

export interface LiveBufferVisuals {
    /** Exact in-code dirty expression/facet highlights + owner metadata. */
    dirtyFacets: LiveDirtyFacetVisual[];
}

/**
 * The exact in-code spans of unapplied edits in `source` against the running
 * committed sources (mute/solo, patterns, params, slider values, EQ and
 * keyframes, track options, or new slots), with owner peer metadata so the
 * editor outlines what is dirty and who claimed it. A slot that does not
 * parse has no spans: its diagnostics say what is wrong. Last come the slots
 * that play and are not in `source`.
 */
export function computeLiveBufferVisuals(
    source: string,
    options: {
        isRunningBuffer: boolean;
        committedSources: ReadonlyMap<string, string>;
        claims?: BufferSlotClaims;
        peers?: readonly SessionPeer[];
        selfId?: string | null;
        schemas?: readonly ModuleSchema[];
        /** The 1-based line of the caret, if it is in `source`. */
        caretLine?: number | null;
    },
): LiveBufferVisuals {
    const {
        caretLine = null,
        claims,
        committedSources,
        isRunningBuffer,
        peers,
        schemas,
        selfId,
    } = options;
    if (!isRunningBuffer || committedSources.size === 0) {
        return { dirtyFacets: [] };
    }
    const tree = buildPatchDocumentTree(
        parseShoreline(source, { cache: false, recover: true }),
    );
    const lines = new LineIndex(source);
    const paramResolver =
        schemas && schemas.length > 0
            ? createFacetParamResolver(schemas)
            : undefined;
    const peerById = new Map((peers ?? []).map((p) => [p.id, p]));

    const dirtyFacets: LiveDirtyFacetVisual[] = [];

    const pushDirtyFacet = createDirtyFacetPusher(dirtyFacets, {
        claims,
        lines,
        peerById,
        selfId,
        source,
    });

    for (const slot of tree.slots) {
        if (slot.kind === 'type' || slot.broken) {
            continue;
        }
        const committedText = committedSources.get(slot.id);
        if (committedText === undefined) {
            pushDirtyFacet(
                {
                    committedSpan: null,
                    committedText: null,
                    facetId: slot.id,
                    kind: 'added',
                    label: 'new',
                    slotId: slot.id,
                    span: slot.span,
                },
                { isNewSlot: true },
            );
        } else if (committedText !== slot.sourceText) {
            const facets = diffSlotFacets(
                committedText,
                slot.sourceText,
                slot.id,
                slot.span.start,
                paramResolver,
            );
            const removedSpans = visibleRemovedSpans(source, facets);
            for (const facet of facets) {
                const span = removedSpans.get(facet) ?? facet.span;
                pushDirtyFacet({ ...facet, span });
            }
        }
    }

    const removed = removedSlots(committedSources, {
        caretLine,
        lineIndex: lines,
        slots: tree.slots,
        source,
    });
    for (const { afterLine, facet } of removed) {
        pushDirtyFacet(facet, { afterLine });
    }

    return { dirtyFacets };
}
