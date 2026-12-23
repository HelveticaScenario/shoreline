import {
    LineIndex,
    type FacetParamResolver,
    type PatchSlotNode,
    type SourceSpan,
} from '@shoreline/lang';
import { slotChanges, slotNameOf as nameOf } from '../../shared/historySlots';
import type { editor } from 'monaco-editor';
import { tokens } from '../design/tokens';
import type { Monaco } from '../hooks/useCustomMonaco';
import type { DirtyHighlight } from '../components/monaco/dirtyHighlights';
import { visibleRemovedSpans } from '../components/monaco/removedFacetSpans';

/** How a node's text differs from the live buffer, placed in the node's text. */
export interface PreviewHighlights {
    /** Slots only the node has, as 1-based inclusive line ranges. */
    added: { startLine: number; endLine: number }[];
    /** Changed code, and what only the buffer has, named where it would sit. */
    changed: Omit<DirtyHighlight, 'group'>[];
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
    const lineOf = (offset: number) => lines.positionAt(offset).line + 1;
    const lastLineOf = ({ span }: PatchSlotNode) =>
        lineOf(Math.max(span.start, span.end - 1));
    const rangeOf = (span: SourceSpan) => {
        const start = lines.positionAt(span.start);
        const end = lines.positionAt(span.end);
        return {
            endColumn: end.character + 1,
            endLineNumber: end.line + 1,
            startColumn: start.character + 1,
            startLineNumber: start.line + 1,
        };
    };

    const changed: PreviewHighlights['changed'] = [];
    const added: PreviewHighlights['added'] = [];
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
            changed.push({
                message: `${nameOf(slot)} differs from the buffer`,
                range: rangeOf(slot.span),
                removed: null,
            });
        }
        const removedSpans = visibleRemovedSpans(nodeText, change.facets);
        for (const facet of change.facets) {
            const { kind, label } = facet;
            const span = removedSpans.get(facet) ?? facet.span;
            changed.push({
                message:
                    kind === 'removed'
                        ? `The buffer has ${label} here`
                        : `${label} differs from the buffer`,
                range: rangeOf(span),
                removed:
                    kind === 'removed' && span.start === span.end
                        ? label
                        : null,
            });
        }
    }

    live.forEach((slot, index) => {
        if (nodeById.has(slot.id)) {
            return;
        }
        const kept = live
            .slice(0, index)
            .findLast((earlier) => nodeById.has(earlier.id));
        const end = kept
            ? lines.offsetAt(
                  lastLineOf(nodeById.get(kept.id)!) - 1,
                  nodeText.length,
              )
            : 0;
        changed.push({
            message: `The buffer has ${nameOf(slot)}; this version does not`,
            range: rangeOf({ end, start: end }),
            removed: nameOf(slot),
        });
    });
    return { added, changed };
}

/** The first line `highlights` mark, or null when nothing differs. */
export function firstChangedLine({
    added,
    changed,
}: PreviewHighlights): number | null {
    const starts = [
        ...added.map(({ startLine }) => startLine),
        ...changed.map(({ range }) => range.startLineNumber),
    ];
    return starts.length > 0 ? Math.min(...starts) : null;
}

/** The preview editor's decorations for `highlights`, in the slot diff look. */
export function previewDecorations(
    monaco: Monaco,
    { added, changed }: PreviewHighlights,
): editor.IModelDeltaDecoration[] {
    const ruler = (color: string) => ({
        color,
        position: monaco.editor.OverviewRulerLane.Left,
    });
    return [
        ...added.map(({ startLine, endLine }) => ({
            options: {
                className: 'history-preview-added',
                hoverMessage: { value: 'Not in the buffer' },
                isWholeLine: true,
                overviewRuler: ruler(tokens.color.palette.teal),
            },
            range: new monaco.Range(startLine, 1, endLine, 1),
        })),
        // In the unclaimed tone: no one owns a difference from history.
        ...changed.map(({ message, range, removed }) => ({
            options: {
                hoverMessage: { value: message },
                overviewRuler: ruler(tokens.color.text.secondary),
                ...(removed === null
                    ? {
                          className:
                              'shoreline-dirty-span shoreline-dirty-span--unclaimed',
                      }
                    : {
                          after: {
                              content: ` ${removed}`,
                              inlineClassName:
                                  'shoreline-dirty-removed shoreline-dirty-removed--unclaimed',
                          },
                          showIfCollapsed: true,
                      }),
            },
            range,
        })),
    ];
}
