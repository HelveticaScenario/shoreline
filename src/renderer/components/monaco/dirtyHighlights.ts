import type { IRange } from 'monaco-editor';
import type { LiveDirtyFacetVisual } from './liveSlotStatus';

/** Whose edit a highlight marks, which sets its color. */
export type DirtyHighlightGroup = 'self' | 'other' | 'orphaned' | 'unclaimed';

export interface DirtyHighlight {
    group: DirtyHighlightGroup;
    range: IRange;
    /** Markdown: what the edit is, whose, and all of the code that plays. */
    hover: string;
    /** The code that plays, in short, to show before `range`. */
    ghost: string | null;
    /** Whether nothing is left in the text for the highlight to outline. */
    isRemoved: boolean;
}

const GHOST_LENGTH = 28;

/** Text in quotes, or one character. */
const TEXT_OR_CHAR = /(['"`])(?:\\[^]|(?!\1)[^\\])*\1|[^]/g;

/** `code` with `...` for all that is inside its outermost brackets. */
function collapse(code: string): string {
    let depth = 0;
    let isShown = true;
    let out = '';
    for (const [part] of code.matchAll(TEXT_OR_CHAR)) {
        if (')]}'.includes(part)) {
            depth -= 1;
        }
        if (depth === 0) {
            out += part;
            isShown = true;
        } else if (isShown) {
            out += '...';
            isShown = false;
        }
        if ('([{'.includes(part)) {
            depth += 1;
        }
    }
    return out;
}

/** `code` on one line, with only its outline if all of it is too long. */
function shorten(code: string): string {
    const line = code.replace(/\s+/g, ' ').trim();
    if (line.length <= GHOST_LENGTH) {
        return line;
    }
    const outline = collapse(line);
    return outline.length > GHOST_LENGTH
        ? `${outline.slice(0, GHOST_LENGTH - 1).trimEnd()}…`
        : outline;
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
                    : `${facet.joint?.before ?? ''}${shorten(facet.playing)}${facet.joint?.after ?? ''}`,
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
