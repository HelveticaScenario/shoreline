import type { CodeStyle } from '@shoreline/lang';
import type {
    ControlCommitResult,
    SemanticControlIntent,
} from '../../shared/sessionTypes';
import { computeSemanticControlCommit } from '../../shared/controlCommit';
import { isLiveAppliedControlIntent } from '../../shared/liveControlSlotSync';
import { matchesOrUnder, remapPath } from './sessionPathMaps';
import { normalizeRelativePath } from './hostWorkspaceFs';
import type { WorkspaceDocStore } from './workspaceDoc';

export interface HostControlQueueDeps {
    docs: WorkspaceDocStore;
    isDisposed: () => boolean;
    loadFile: (
        normalizedPath: string,
    ) => Promise<{ content: string; savedContent: string; state: Uint8Array }>;
    getCodeStyle: () => CodeStyle;
    /** Called right before a live-applied control edit mutates Yjs so committed baselines stay in sync. */
    onBeforeApplyLiveControl?: (
        intent: SemanticControlIntent,
        style: CodeStyle,
        fromTrackOverride?: boolean,
    ) => void;
}

/**
 * Strict FIFO serialization queue for Host semantic control commits.
 * Resolves Yjs RelativePositions against the freshest doc state and tracks
 * `.track(...)` removals across sequential mixer intents before the next run.
 */
export class HostControlCommitQueue {
    private queue: Promise<unknown> = Promise.resolve();
    private readonly droppedTracks = new Set<string>();

    constructor(private readonly deps: HostControlQueueDeps) {}

    drain(): Promise<unknown> {
        return this.queue;
    }

    clearBuffer(normalizedPath: string): void {
        const prefix = `${normalizedPath}\0`;
        for (const key of [...this.droppedTracks]) {
            if (key.startsWith(prefix)) {
                this.droppedTracks.delete(key);
            }
        }
    }

    remapPaths(oldNorm: string, newNorm: string): void {
        for (const key of [...this.droppedTracks]) {
            const sep = key.indexOf('\0');
            if (sep !== -1) {
                const buf = key.slice(0, sep);
                const remapped = remapPath(buf, oldNorm, newNorm);
                if (remapped !== buf) {
                    this.droppedTracks.delete(key);
                    this.droppedTracks.add(`${remapped}${key.slice(sep)}`);
                }
            }
        }
    }

    deletePaths(normalized: string): void {
        for (const key of [...this.droppedTracks]) {
            const sep = key.indexOf('\0');
            if (sep !== -1 && matchesOrUnder(key.slice(0, sep), normalized)) {
                this.droppedTracks.delete(key);
            }
        }
    }

    enqueue(
        intent: SemanticControlIntent,
        authorPeerId?: string,
    ): Promise<ControlCommitResult> {
        const normalized: SemanticControlIntent = {
            ...intent,
            bufferPath: normalizeRelativePath(intent.bufferPath),
        };
        const task = this.queue.then(async () => {
            if (this.deps.isDisposed()) {
                return {
                    applied: false,
                    reason: 'missing',
                } satisfies ControlCommitResult;
            }
            let currentSource = this.deps.docs.getContent(
                normalized.bufferPath,
            );
            if (currentSource === null) {
                const loaded = await this.deps.loadFile(normalized.bufferPath);
                currentSource =
                    this.deps.docs.getContent(normalized.bufferPath) ??
                    loaded.content;
            }

            let resolvedAnchor: number | undefined;
            if (
                (normalized.kind === 'eq' ||
                    normalized.kind === 'keyframes' ||
                    normalized.kind === 'scope') &&
                normalized.anchorRelPos
            ) {
                const resolved = this.deps.docs.resolveRelativePosition(
                    normalized.bufferPath,
                    normalized.anchorRelPos,
                );
                if (resolved !== null) {
                    resolvedAnchor = resolved;
                }
            }

            let fromTrackOverride: boolean | undefined;
            let trackKeyForDrop: string | undefined;
            if (normalized.kind === 'mixer' && !normalized.main) {
                trackKeyForDrop = `${normalized.bufferPath}\0${normalized.trackKey}`;
                if (this.droppedTracks.has(trackKeyForDrop)) {
                    fromTrackOverride = false;
                }
            }

            const style = this.deps.getCodeStyle();
            const computed = computeSemanticControlCommit(
                currentSource,
                normalized,
                {
                    fromTrackOverride,
                    resolvedAnchor,
                    style,
                },
            );
            if (
                computed.result.applied &&
                computed.edits &&
                computed.edits.length > 0
            ) {
                if (isLiveAppliedControlIntent(normalized)) {
                    this.deps.onBeforeApplyLiveControl?.(
                        normalized,
                        style,
                        fromTrackOverride,
                    );
                }
                this.deps.docs.applyHostAtomicEdits(
                    normalized.bufferPath,
                    computed.edits,
                    authorPeerId,
                );
                if (
                    trackKeyForDrop &&
                    normalized.kind === 'mixer' &&
                    normalized.action.type !== 'state'
                ) {
                    if (computed.result.dropsTrack) {
                        this.droppedTracks.add(trackKeyForDrop);
                    } else {
                        this.droppedTracks.delete(trackKeyForDrop);
                    }
                }
            }
            return computed.result;
        });
        this.queue = task.catch(() => {});
        return task;
    }
}
