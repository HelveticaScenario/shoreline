import type { LiveDirtyFacetVisual } from './liveSlotStatus';

export type DirtyHighlightGroup = 'self' | 'other' | 'orphaned' | 'unclaimed';

export interface DirtyHighlightSegment {
    line: number;
    startColumn: number;
    endColumn: number;
    group: DirtyHighlightGroup;
    message: string;
}

export interface DirtyRemovedMarker {
    line: number;
    column: number;
    label: string;
    group: DirtyHighlightGroup;
    message: string;
}

/**
 * Expands dirty facet ranges into per-line segments and merges horizontally
 * touching or overlapping segments of the same visual group (`self`, `other`,
 * `orphaned`, `unclaimed`) on each line so adjacent highlights render as one continuous
 * outline.
 */
export function layoutDirtyHighlights(
    dirtyFacets: readonly LiveDirtyFacetVisual[],
    maxLine: number,
    lineMaxColumn: (line: number) => number,
    connected: boolean,
): {
    segments: DirtyHighlightSegment[];
    removedMarkers: DirtyRemovedMarker[];
} {
    const removedMarkers: DirtyRemovedMarker[] = [];
    interface RawSeg {
        line: number;
        startColumn: number;
        endColumn: number;
        group: DirtyHighlightGroup;
        messages: string[];
    }
    const byGroupAndLine = new Map<string, RawSeg[]>();

    for (const f of dirtyFacets) {
        const startLine = Math.max(1, Math.min(f.startLine, maxLine));
        const endLine = Math.max(startLine, Math.min(f.endLine, maxLine));
        const group: DirtyHighlightGroup = f.isOrphaned
            ? 'orphaned'
            : f.ownerPeerId && !f.isSelf
              ? 'other'
              : connected && !f.ownerPeerId
                ? 'unclaimed'
                : 'self';

        if (
            f.kind === 'removed' &&
            startLine === endLine &&
            f.startColumn === f.endColumn
        ) {
            removedMarkers.push({
                column: f.startColumn,
                group,
                label: f.label,
                line: startLine,
                message: f.message,
            });
            continue;
        }

        for (let line = startLine; line <= endLine; line++) {
            const lineMax = Math.max(1, lineMaxColumn(line));
            const startColumn =
                line === startLine
                    ? Math.max(1, Math.min(f.startColumn, lineMax))
                    : 1;
            const endColumn =
                line === endLine
                    ? Math.max(startColumn, Math.min(f.endColumn, lineMax))
                    : lineMax;
            if (endColumn <= startColumn) {
                continue;
            }
            const key = `${group}:${line}`;
            let bucket = byGroupAndLine.get(key);
            if (!bucket) {
                bucket = [];
                byGroupAndLine.set(key, bucket);
            }
            bucket.push({
                endColumn,
                group,
                line,
                messages: [f.message],
                startColumn,
            });
        }
    }

    const segments: DirtyHighlightSegment[] = [];
    for (const list of byGroupAndLine.values()) {
        list.sort(
            (a, b) =>
                a.startColumn - b.startColumn || a.endColumn - b.endColumn,
        );
        const merged: RawSeg[] = [];
        for (const seg of list) {
            const prev = merged[merged.length - 1];
            if (prev && seg.startColumn <= prev.endColumn) {
                if (seg.endColumn > prev.endColumn) {
                    prev.endColumn = seg.endColumn;
                }
                for (const m of seg.messages) {
                    if (!prev.messages.includes(m)) {
                        prev.messages.push(m);
                    }
                }
            } else {
                merged.push({ ...seg, messages: [...seg.messages] });
            }
        }
        for (const seg of merged) {
            segments.push({
                endColumn: seg.endColumn,
                group: seg.group,
                line: seg.line,
                message: seg.messages.join('\n'),
                startColumn: seg.startColumn,
            });
        }
    }

    segments.sort((a, b) => a.line - b.line || a.startColumn - b.startColumn);

    return { removedMarkers, segments };
}
