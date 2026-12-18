import {
    buildPatchDocumentTree,
    LineIndex,
    parseShoreline,
} from '@shoreline/lang';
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

/**
 * Computes live per-slot visual states directly from the current buffer source
 * and the latest applied run snapshot:
 * - `broken`: direct syntax, validation, or runtime error in this slot.
 * - `transient_broken`: downstream slot blocked by a broken upstream `const`,
 *   group, bus, or track tap (both statically while typing and from runtime
 *   propagation).
 * - `dirty`: statically valid slot whose live source diverges from the
 *   currently running committed graph (unapplied edits waiting for Cmd+Enter).
 */
export function computeLiveSlotVisuals(
    source: string,
    options: {
        isRunningBuffer: boolean;
        committedSources: ReadonlyMap<string, string>;
        runtimeStatuses: ReadonlyMap<string, RecordedSlotRuntimeStatus>;
    },
): LiveSlotVisual[] {
    if (!source.trim()) {
        return [];
    }
    const parsed = parseShoreline(source, { cache: false, recover: true });
    const tree = buildPatchDocumentTree(parsed);
    const lines = new LineIndex(source);
    const { committedSources, isRunningBuffer, runtimeStatuses } = options;

    // Identify slots that are directly broken statically or at runtime, so we
    // can also mark downstream symbolic dependents (group/bus/trackTap) as
    // transiently broken when their target isn't committed yet.
    const brokenSlotIds = new Set<string>();
    const brokenUncommittedTrackIds = new Set<string>();
    for (const slot of tree.slots) {
        if (
            slot.validity === 'syntax_error' ||
            slot.validity === 'validation_error'
        ) {
            brokenSlotIds.add(slot.id);
            if (!committedSources.has(slot.id)) {
                brokenUncommittedTrackIds.add(slot.id);
            }
        }
    }

    const visuals: LiveSlotVisual[] = [];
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
            visuals.push({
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
            visuals.push({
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
            visuals.push({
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

        // 4. Dirty state: buffer is running and this valid slot differs from committed audio
        if (isRunningBuffer && committedSources.size > 0) {
            const committedText = committedSources.get(slot.id);
            if (committedText === undefined) {
                visuals.push({
                    endLine,
                    headerEndColumn,
                    kind: 'dirty',
                    message: 'New slot not yet applied (Cmd+Enter to apply)',
                    slotId: slot.id,
                    startLine,
                });
            } else if (committedText !== slot.sourceText) {
                visuals.push({
                    endLine,
                    headerEndColumn,
                    kind: 'dirty',
                    message: 'Unapplied edits (Cmd+Enter to apply)',
                    slotId: slot.id,
                    startLine,
                });
            }
        }
    }

    return visuals;
}
