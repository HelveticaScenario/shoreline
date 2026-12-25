import type { ModuleSchema } from '@modular/core';
import { slotsOf } from '../../shared/historySlots';
import {
    dirtyHighlights,
    type DirtyHighlight,
} from '../components/monaco/dirtyHighlights';
import {
    computeLiveBufferVisuals,
    type LiveDirtyFacetVisual,
} from '../components/monaco/liveSlotStatus';

function messageOf({ kind, label, playing }: LiveDirtyFacetVisual): string {
    if (playing === null) {
        return 'Not in the buffer';
    }
    return kind === 'removed'
        ? `The buffer has ${label}`
        : `${label} differs from the buffer`;
}

/**
 * How an update's text differs from the live buffer, marked in the update's
 * text as the editor marks edits that have yet to play: here it is what the
 * buffer has that each ghost shows.
 */
export function previewHighlights(
    liveText: string,
    updateText: string,
    schemas: readonly ModuleSchema[] = [],
): DirtyHighlight[] {
    const { dirtyFacets } = computeLiveBufferVisuals(updateText, {
        committedSources: new Map(
            slotsOf(liveText).map(({ id, sourceText }) => [id, sourceText]),
        ),
        schemas,
    });
    // In the unclaimed tone: no one owns a difference from history.
    return dirtyHighlights(
        dirtyFacets.map((facet) => ({ ...facet, message: messageOf(facet) })),
        true,
        'In the buffer',
    );
}

/** The first line `highlights` mark, or null when nothing differs. */
export function firstChangedLine(
    highlights: readonly DirtyHighlight[],
): number | null {
    const lines = highlights.map(({ afterLine, range }) =>
        afterLine === null ? range.startLineNumber : Math.max(1, afterLine),
    );
    return lines.length > 0 ? Math.min(...lines) : null;
}
