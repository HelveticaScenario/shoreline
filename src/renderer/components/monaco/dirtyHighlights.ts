import type { IRange } from 'monaco-editor';
import type { LiveDirtyFacetVisual } from './liveSlotStatus';

/** Whose edit a highlight marks, which sets its color. */
export type DirtyHighlightGroup = 'self' | 'other' | 'orphaned' | 'unclaimed';

export interface DirtyHighlight {
    group: DirtyHighlightGroup;
    range: IRange;
    /** Markdown: what the edit is, whose, and all of the code that plays. */
    hover: string;
    /** The code that plays, in short, to show after `range`. */
    ghost: string | null;
    /** Whether nothing is left in the text for the highlight to outline. */
    isRemoved: boolean;
}

const GHOST_LENGTH = 28;

/** `code` on one line, cut to a length that leaves the line readable. */
function shorten(code: string): string {
    const line = code.replace(/\s+/g, ' ').trim();
    return line.length > GHOST_LENGTH
        ? `${line.slice(0, GHOST_LENGTH - 1).trimEnd()}…`
        : line;
}

/** A code block of `code`, fenced by more backticks than it holds in a row. */
function codeBlock(code: string): string {
    const runs = [...code.matchAll(/`+/g)].map(([ticks]) => ticks.length);
    const fence = '`'.repeat(Math.max(2, ...runs) + 1);
    return `${fence}typescript\n${code}\n${fence}`;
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
        // A step taken out by commenting it still shows what it was.
        const isCommentedOut = facet.kind === 'removed' && !isEmpty;
        return {
            group: groupOf(facet, connected),
            ghost:
                facet.playing === null || isCommentedOut
                    ? null
                    : shorten(facet.playing),
            hover:
                facet.playing === null
                    ? facet.message
                    : `${facet.message}\n\nPlaying:\n\n${codeBlock(facet.playing)}`,
            isRemoved: facet.kind === 'removed' && isEmpty,
            range: {
                endColumn: facet.endColumn,
                endLineNumber: facet.endLine,
                startColumn: facet.startColumn,
                startLineNumber: facet.startLine,
            },
        };
    });
}
