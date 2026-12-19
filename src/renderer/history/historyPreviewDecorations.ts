import {
    LineIndex,
    type DirtyFacetKind,
    type FacetParamResolver,
    type PatchSlotNode,
} from '@shoreline/lang';
import { slotChanges, slotNameOf as nameOf } from '../../shared/historySlots';
import type { editor } from 'monaco-editor';
import { tokens } from '../design/tokens';
import type { Monaco } from '../hooks/useCustomMonaco';
import {
    layoutDirtyHighlights,
    type DirtyHighlightSegment,
    type DirtyRemovedMarker,
} from '../components/monaco/dirtyHighlightLayout';
import type { LiveDirtyFacetVisual } from '../components/monaco/liveSlotStatus';

/** A slot of the node that the buffer lacks or holds with other text. */
export interface PreviewSlot {
    slotId: string;
    name: string;
    kind: 'added' | 'changed';
    /** The 1-based line the slot starts on in the node's text. */
    line: number;
}

/** How a node's text differs from the live buffer, placed in the node's text. */
export interface PreviewHighlights {
    /** Slots only the node has, as 1-based inclusive line ranges. */
    added: { startLine: number; endLine: number }[];
    /** Changed code, one segment per line. */
    segments: DirtyHighlightSegment[];
    /** Slots and facets only the buffer has, named where they would sit. */
    removedMarkers: DirtyRemovedMarker[];
    /** The added and changed slots, each with the 1-based line it starts on. */
    differing: PreviewSlot[];
}

/**
 * The slot diff from each of the live buffer's slots to the node's: changed
 * facets outlined, slots the buffer lacks marked whole, and slots only the
 * buffer has named after the nearest earlier slot both keep.
 */
export function previewHighlights(
    liveText: string,
    nodeText: string,
    resolveParamName?: FacetParamResolver,
): PreviewHighlights {
    const {
        after: nodeById,
        before: live,
        changes,
    } = slotChanges(liveText, nodeText, resolveParamName);
    const lines = new LineIndex(nodeText);
    const lineLengths = nodeText
        .split('\n')
        .map((line) => line.replace(/\r$/, '').length);
    const lineMaxColumn = (line: number) => (lineLengths[line - 1] ?? 0) + 1;
    const lineOf = (offset: number) => lines.positionAt(offset).line + 1;
    const lastLineOf = (slot: PatchSlotNode) =>
        lineOf(Math.max(slot.span.start, slot.span.end - 1));

    const facets: LiveDirtyFacetVisual[] = [];
    const push = (
        slot: PatchSlotNode,
        facetId: string,
        kind: DirtyFacetKind,
        label: string,
        start: { line: number; column: number },
        end: { line: number; column: number },
        message: string,
    ) =>
        facets.push({
            endColumn: end.column,
            endLine: end.line,
            facetId,
            isSelf: false,
            kind,
            label,
            message,
            ownerName: null,
            ownerPeerId: null,
            slotId: slot.id,
            startColumn: start.column,
            startLine: start.line,
        });
    const at = (offset: number) => {
        const position = lines.positionAt(offset);
        return { column: position.character + 1, line: position.line + 1 };
    };

    const added: PreviewHighlights['added'] = [];
    const differing = changes.map(({ kind, slot }) => ({
        kind,
        line: lineOf(slot.span.start),
        name: nameOf(slot),
        slotId: slot.id,
    }));
    for (const change of changes) {
        const { slot } = change;
        if (change.kind === 'added') {
            added.push({
                endLine: lastLineOf(slot),
                startLine: lineOf(slot.span.start),
            });
            continue;
        }
        if (change.facets.length === 0) {
            push(
                slot,
                slot.id,
                'structural',
                nameOf(slot),
                at(slot.span.start),
                at(slot.span.end),
                `${nameOf(slot)} differs from the buffer`,
            );
        }
        for (const facet of change.facets) {
            push(
                slot,
                facet.facetId,
                facet.kind,
                facet.label,
                at(facet.span.start),
                at(facet.span.end),
                facet.kind === 'removed'
                    ? `The buffer has ${facet.label} here`
                    : `${facet.label} differs from the buffer`,
            );
        }
    }

    live.forEach((slot, index) => {
        if (nodeById.has(slot.id)) {
            return;
        }
        const kept = live
            .slice(0, index)
            .findLast((earlier) => nodeById.has(earlier.id));
        const line = kept ? lastLineOf(nodeById.get(kept.id)!) : 1;
        const place = { column: kept ? lineMaxColumn(line) : 1, line };
        push(
            slot,
            slot.id,
            'removed',
            nameOf(slot),
            place,
            place,
            `The buffer has ${nameOf(slot)}; this version does not`,
        );
    });

    const { removedMarkers, segments } = layoutDirtyHighlights(
        facets,
        lineLengths.length,
        lineMaxColumn,
        // In the unclaimed tone: no one owns a difference from history.
        true,
    );
    return { added, differing, removedMarkers, segments };
}

/** The preview editor's decorations for `highlights`, in the slot diff look. */
export function previewDecorations(
    monaco: Monaco,
    { added, removedMarkers, segments }: PreviewHighlights,
): editor.IModelDeltaDecoration[] {
    const ruler = (color: string) => ({
        color,
        position: monaco.editor.OverviewRulerLane.Left,
    });
    return [
        ...added.map(({ startLine, endLine }) => ({
            options: {
                className: 'shoreline-slot-diff-updated',
                hoverMessage: { value: 'Not in the buffer' },
                isWholeLine: true,
                overviewRuler: ruler(tokens.color.palette.teal),
            },
            range: new monaco.Range(startLine, 1, endLine, 1),
        })),
        ...segments.map((seg) => ({
            options: {
                className:
                    'shoreline-dirty-span shoreline-dirty-span--unclaimed',
                hoverMessage: { value: seg.message },
                overviewRuler: ruler(tokens.color.text.secondary),
            },
            range: new monaco.Range(
                seg.line,
                seg.startColumn,
                seg.line,
                seg.endColumn,
            ),
        })),
        ...removedMarkers.map((m) => ({
            options: {
                after: {
                    content: ` ${m.label}`,
                    inlineClassName:
                        'shoreline-dirty-removed shoreline-dirty-removed--unclaimed',
                },
                hoverMessage: { value: m.message },
                overviewRuler: ruler(tokens.color.text.secondary),
                showIfCollapsed: true,
            },
            range: new monaco.Range(m.line, m.column, m.line, m.column),
        })),
    ];
}
