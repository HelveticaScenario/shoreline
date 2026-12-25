import type { IRange } from 'monaco-editor';
import type { LiveDirtyFacetVisual } from './liveSlotStatus';

/** Whose edit a highlight marks, which sets its color. */
export type DirtyHighlightGroup = 'self' | 'other' | 'orphaned' | 'unclaimed';

export interface DirtyHighlight {
    group: DirtyHighlightGroup;
    message: string;
    range: IRange;
    /** What was taken out at an empty `range`; null for text still there. */
    removed: string | null;
}

function groupOf(
    facet: LiveDirtyFacetVisual,
    connected: boolean,
): DirtyHighlightGroup {
    if (facet.isOrphaned) {
        return 'orphaned';
    }
    if (facet.ownerPeerId && !facet.isSelf) {
        return 'other';
    }
    return connected && !facet.ownerPeerId ? 'unclaimed' : 'self';
}

/** One highlight per dirty facet; Monaco joins those of one group that touch. */
export function dirtyHighlights(
    facets: readonly LiveDirtyFacetVisual[],
    connected: boolean,
): DirtyHighlight[] {
    return facets.map((facet) => {
        const isEmpty =
            facet.startLine === facet.endLine &&
            facet.startColumn === facet.endColumn;
        return {
            group: groupOf(facet, connected),
            message: facet.message,
            range: {
                endColumn: facet.endColumn,
                endLineNumber: facet.endLine,
                startColumn: facet.startColumn,
                startLineNumber: facet.startLine,
            },
            removed: facet.kind === 'removed' && isEmpty ? facet.label : null,
        };
    });
}
