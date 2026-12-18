import {
    buildPatchDocumentTree,
    diffSlotFacets,
    facetCovers,
    LineIndex,
    parseShoreline,
    type DirtyFacetKind,
} from '@shoreline/lang';
import type {
    BufferSlotClaims,
    SessionPeer,
    SlotClaimRecord,
} from '../../../shared/sessionTypes';
import type { RecordedSlotRuntimeStatus } from '../../app/slotRunState';

export type LiveSlotVisualKind = 'broken' | 'transient_broken' | 'dirty';

export interface LiveSlotVisual {
    slotId: string;
    kind: LiveSlotVisualKind;
    /** 1-based inclusive start line. */
    startLine: number;
    /** 1-based inclusive end line. */
    endLine: number;
    /** 1-based end column of the header line (for inline transient-block badge). */
    headerEndColumn: number;
    /** Concise hover explanation shown in the editor. */
    message: string;
    /** Optional short inline badge for transient breakages (e.g. "blocked by const scale"). */
    inlineBadge?: string;
}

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
    /** Claiming peer metadata when in a multiplayer session; null if solo / unclaimed. */
    ownerPeerId: string | null;
    ownerName: string | null;
    ownerColor: string | null;
    isSelf: boolean;
    message: string;
}

export interface LiveBufferVisuals {
    /** Slot-level error / transient-error highlights. */
    slots: LiveSlotVisual[];
    /** Exact in-code dirty expression/facet highlights + owner metadata. */
    dirtyFacets: LiveDirtyFacetVisual[];
}

function formatSlotName(slotId: string): string {
    if (slotId.startsWith('const:')) {
        return `const ${slotId.slice('const:'.length)}`;
    }
    if (slotId.startsWith('track:')) {
        return slotId.slice('track:'.length);
    }
    if (slotId.startsWith('setting:')) {
        return slotId.slice('setting:'.length);
    }
    if (slotId.startsWith('call:')) {
        return slotId.slice('call:'.length);
    }
    if (slotId.startsWith('stmt:')) {
        return 'statement';
    }
    return slotId;
}

function headerEndCol(
    source: string,
    lines: LineIndex,
    zeroBasedLine: number,
): number {
    const lineStart = lines.offsetAt(zeroBasedLine, 0);
    const nl = source.indexOf('\n', lineStart);
    let end = nl === -1 ? source.length : nl;
    if (end > lineStart && source.charCodeAt(end - 1) === 13) {
        end -= 1;
    }
    return end - lineStart + 1;
}

function findOwnerClaim(
    claims: BufferSlotClaims | undefined,
    facetId: string,
): SlotClaimRecord | null {
    if (!claims) {
        return null;
    }
    const direct = claims[facetId];
    if (direct) {
        return direct;
    }
    let best: SlotClaimRecord | null = null;
    for (const rec of Object.values(claims)) {
        if (facetCovers(rec.slotId, facetId)) {
            // Prefer the most specific covering claim.
            if (!best || rec.slotId.length > best.slotId.length) {
                best = rec;
            }
        }
    }
    return best;
}

/**
 * Computes live per-slot error states AND exact in-code dirty facet highlights
 * directly from the current buffer source, last applied committed sources, and
 * active multiplayer claims:
 * - `slots` (`broken` / `transient_broken`): direct syntax/validation/runtime
 *   errors and downstream slots transitively blocked by them.
 * - `dirtyFacets`: exact in-code spans of unapplied edits (mute/solo, patterns,
 *   params, slider values, EQ/keyframes, track options, or new slots) with
 *   owner peer metadata so the editor outlines what is dirty and who claimed it.
 */
export function computeLiveBufferVisuals(
    source: string,
    options: {
        isRunningBuffer: boolean;
        committedSources: ReadonlyMap<string, string>;
        runtimeStatuses: ReadonlyMap<string, RecordedSlotRuntimeStatus>;
        claims?: BufferSlotClaims;
        peers?: readonly SessionPeer[];
        selfId?: string | null;
    },
): LiveBufferVisuals {
    if (!source.trim()) {
        return { dirtyFacets: [], slots: [] };
    }
    const parsed = parseShoreline(source, { cache: false, recover: true });
    const tree = buildPatchDocumentTree(parsed);
    const lines = new LineIndex(source);
    const {
        claims,
        committedSources,
        isRunningBuffer,
        peers,
        runtimeStatuses,
        selfId,
    } = options;
    const peerById = new Map((peers ?? []).map((p) => [p.id, p]));

    const brokenUncommittedTrackIds = new Set<string>();
    for (const slot of tree.slots) {
        if (
            slot.validity === 'syntax_error' ||
            slot.validity === 'validation_error'
        ) {
            if (!committedSources.has(slot.id)) {
                brokenUncommittedTrackIds.add(slot.id);
            }
        }
    }

    const slots: LiveSlotVisual[] = [];
    const dirtyFacets: LiveDirtyFacetVisual[] = [];

    const pushDirtyFacet = (
        slotId: string,
        facetId: string,
        kind: DirtyFacetKind,
        label: string,
        startOffset: number,
        endOffset: number,
        isNewSlot = false,
    ) => {
        const clampedStart = Math.max(0, Math.min(startOffset, source.length));
        const clampedEnd =
            kind === 'removed' && startOffset === endOffset
                ? clampedStart
                : Math.max(
                      clampedStart,
                      Math.min(
                          endOffset > clampedStart
                              ? endOffset
                              : clampedStart + 1,
                          source.length,
                      ),
                  );
        const startPos = lines.positionAt(clampedStart);
        const endPos = lines.positionAt(clampedEnd);
        const claim = findOwnerClaim(claims, facetId);
        const peer = claim ? peerById.get(claim.peerId) : undefined;
        const isSelf = Boolean(claim && selfId && claim.peerId === selfId);
        const ownerName = claim
            ? isSelf
                ? 'you'
                : (peer?.name ?? 'Peer')
            : null;
        const message = isNewSlot
            ? ownerName
                ? `New slot · ${ownerName}`
                : 'New slot (unapplied)'
            : kind === 'removed'
              ? ownerName
                  ? `Removed ${label} · ${ownerName}`
                  : `Removed ${label}`
              : ownerName
                ? `Unapplied ${label} edit · ${ownerName}`
                : `Unapplied ${label} edit`;
        dirtyFacets.push({
            endColumn: endPos.character + 1,
            endLine: endPos.line + 1,
            facetId,
            isSelf,
            kind,
            label,
            message,
            ownerColor: peer?.color ?? null,
            ownerName,
            ownerPeerId: claim?.peerId ?? null,
            slotId,
            startColumn: startPos.character + 1,
            startLine: startPos.line + 1,
        });
    };

    for (const slot of tree.slots) {
        if (slot.kind === 'type') {
            continue;
        }
        const startPos = lines.positionAt(slot.span.start);
        const startLine = startPos.line + 1;
        const endLine =
            lines.positionAt(Math.max(slot.span.start, slot.span.end - 1))
                .line + 1;
        const headerEndColumn = headerEndCol(source, lines, startPos.line);
        const hasRunningVersion =
            isRunningBuffer && committedSources.has(slot.id);
        const runSuffix = isRunningBuffer
            ? hasRunningVersion
                ? ' (previous version still running)'
                : ' (not running yet)'
            : '';

        // 1. Direct static breakage (syntax or validation error in this slot)
        if (
            slot.validity === 'syntax_error' ||
            slot.validity === 'validation_error'
        ) {
            const firstDiag = slot.diagnostics[0]?.message;
            const detail =
                firstDiag ??
                (slot.validity === 'syntax_error'
                    ? 'Syntax error'
                    : 'Validation error');
            slots.push({
                endLine,
                headerEndColumn,
                kind: 'broken',
                message: `${detail}${runSuffix}`,
                slotId: slot.id,
                startLine,
            });
            continue;
        }

        // 2. Static transient breakage (upstream const error or broken uncommitted symbolic target)
        const symbolicBlockers: string[] = [];
        if (
            slot.deps.groupParent &&
            brokenUncommittedTrackIds.has(slot.deps.groupParent)
        ) {
            symbolicBlockers.push(slot.deps.groupParent);
        }
        for (const dep of [...slot.deps.busSends, ...slot.deps.trackTaps]) {
            if (brokenUncommittedTrackIds.has(dep)) {
                symbolicBlockers.push(dep);
            }
        }
        if (slot.validity === 'upstream_error' || symbolicBlockers.length > 0) {
            const blockers = [
                ...new Set([...slot.upstreamBlockers, ...symbolicBlockers]),
            ];
            const names = blockers.map(formatSlotName);
            const label = names.length > 0 ? names.join(', ') : 'upstream';
            slots.push({
                endLine,
                headerEndColumn,
                inlineBadge: `blocked by ${label}`,
                kind: 'transient_broken',
                message: `Transiently blocked by broken upstream: ${label}${runSuffix}`,
                slotId: slot.id,
                startLine,
            });
            continue;
        }

        // 3. Runtime / merge breakage from the latest run (if live text hasn't been edited past it)
        const runtime = isRunningBuffer
            ? runtimeStatuses.get(slot.id)
            : undefined;
        if (
            runtime &&
            runtime.reason !== 'unclaimed' &&
            (runtime.recordedSourceText === undefined ||
                runtime.recordedSourceText === slot.sourceText)
        ) {
            const isTransient =
                runtime.reason === 'upstream_error' ||
                runtime.reason === 'blocked_by_dependent';
            const blockerNames = (runtime.blockers ?? []).map(formatSlotName);
            const inlineBadge =
                isTransient && blockerNames.length > 0
                    ? `blocked by ${blockerNames.join(', ')}`
                    : undefined;
            slots.push({
                endLine,
                headerEndColumn,
                ...(inlineBadge ? { inlineBadge } : {}),
                kind: isTransient ? 'transient_broken' : 'broken',
                message:
                    runtime.errorMessage ??
                    (isTransient
                        ? `Blocked by upstream/dependent error${runSuffix}`
                        : `Runtime error${runSuffix}`),
                slotId: slot.id,
                startLine,
            });
            continue;
        }

        // 4. Granular dirty state: exact changed code spans vs currently running committed audio
        if (isRunningBuffer && committedSources.size > 0) {
            const committedText = committedSources.get(slot.id);
            if (committedText === undefined) {
                pushDirtyFacet(
                    slot.id,
                    slot.id,
                    'added',
                    'new',
                    slot.span.start,
                    slot.span.end,
                    true,
                );
            } else if (committedText !== slot.sourceText) {
                const diff = diffSlotFacets(
                    committedText,
                    slot.sourceText,
                    slot.id,
                    slot.span.start,
                );
                for (const facet of diff.facets) {
                    pushDirtyFacet(
                        slot.id,
                        facet.facetId,
                        facet.kind,
                        facet.label,
                        facet.span.start,
                        facet.span.end,
                    );
                }
            }
        }
    }

    return { dirtyFacets, slots };
}

export type DirtyHighlightGroup = 'self' | 'other' | 'unclaimed';

export interface DirtyHighlightSegment {
    line: number;
    startColumn: number;
    endColumn: number;
    group: DirtyHighlightGroup;
    message: string;
    flatTL: boolean;
    flatTR: boolean;
    flatBL: boolean;
    flatBR: boolean;
}

export interface DirtyRemovedMarker {
    line: number;
    column: number;
    label: string;
    group: DirtyHighlightGroup;
    message: string;
}

/**
 * Expands dirty facet ranges into per-line segments, merges horizontally
 * touching or overlapping segments of the same visual group (self / other /
 * unclaimed), and computes corner-flattening flags for vertically adjacent
 * segments of the same group so contiguous highlights render as one continuous
 * outlined shape with zero internal seams.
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
        const group: DirtyHighlightGroup =
            f.ownerPeerId && !f.isSelf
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

    // Merge touching or overlapping horizontal segments per (group, line).
    const mergedByGroupAndLine = new Map<string, RawSeg[]>();
    for (const [key, list] of byGroupAndLine) {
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
        mergedByGroupAndLine.set(key, merged);
    }

    // Compute corner flattening against adjacent lines of the same group.
    const coversLeft = (
        neighbors: readonly RawSeg[] | undefined,
        col: number,
    ): boolean =>
        Boolean(
            neighbors?.some((n) => n.startColumn <= col && n.endColumn > col),
        );
    const coversRight = (
        neighbors: readonly RawSeg[] | undefined,
        col: number,
    ): boolean =>
        Boolean(
            neighbors?.some((n) => n.startColumn < col && n.endColumn >= col),
        );

    const segments: DirtyHighlightSegment[] = [];
    for (const list of mergedByGroupAndLine.values()) {
        for (const seg of list) {
            const above = mergedByGroupAndLine.get(
                `${seg.group}:${seg.line - 1}`,
            );
            const below = mergedByGroupAndLine.get(
                `${seg.group}:${seg.line + 1}`,
            );
            segments.push({
                endColumn: seg.endColumn,
                flatBL: coversLeft(below, seg.startColumn),
                flatBR: coversRight(below, seg.endColumn),
                flatTL: coversLeft(above, seg.startColumn),
                flatTR: coversRight(above, seg.endColumn),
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

/**
 * Backward-compatible summary returning slot-level visuals including a `dirty`
 * entry for any slot that has one or more dirty facets.
 */
export function computeLiveSlotVisuals(
    source: string,
    options: {
        isRunningBuffer: boolean;
        committedSources: ReadonlyMap<string, string>;
        runtimeStatuses: ReadonlyMap<string, RecordedSlotRuntimeStatus>;
        claims?: BufferSlotClaims;
        peers?: readonly SessionPeer[];
        selfId?: string | null;
    },
): LiveSlotVisual[] {
    const res = computeLiveBufferVisuals(source, options);
    const seen = new Set(res.slots.map((s) => s.slotId));
    const out = [...res.slots];
    for (const f of res.dirtyFacets) {
        if (seen.has(f.slotId)) {
            continue;
        }
        seen.add(f.slotId);
        out.push({
            endLine: f.endLine,
            headerEndColumn: f.endColumn,
            kind: 'dirty',
            message: f.message,
            slotId: f.slotId,
            startLine: f.startLine,
        });
    }
    return out;
}
