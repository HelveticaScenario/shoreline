import type { CodeStyle } from '@shoreline/lang';
import type {
    ControlCommitResult,
    SemanticControlIntent,
} from '../../shared/sessionTypes';
import { computeSemanticControlCommit } from '../../shared/controlCommit';
import { normalizeRelativePath } from './hostWorkspaceFs';
import type { WorkspaceDocStore } from './workspaceDoc';

export interface HostControlQueueDeps {
    docs: WorkspaceDocStore;
    isDisposed: () => boolean;
    loadFile: (
        normalizedPath: string,
    ) => Promise<{ content: string; savedContent: string; state: Uint8Array }>;
    getCodeStyle: () => CodeStyle;
    /** Writes a control `authorPeerId` set in what plays, before the text changes. */
    playControl: (intent: SemanticControlIntent, authorPeerId?: string) => void;
}

/**
 * Strict FIFO serialization queue for Host semantic control commits.
 * Resolves Yjs RelativePositions against the freshest doc state.
 */
export class HostControlCommitQueue {
    private queue: Promise<unknown> = Promise.resolve();

    constructor(private readonly deps: HostControlQueueDeps) {}

    drain(): Promise<unknown> {
        return this.queue;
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

            const { edits, result } = computeSemanticControlCommit(
                currentSource,
                normalized,
                {
                    resolvedAnchor,
                    style: this.deps.getCodeStyle(),
                },
            );
            // What plays can differ from a text that has the value already.
            if (result.applied || result.reason === 'no-change') {
                this.deps.playControl(normalized, authorPeerId);
            }
            if (result.applied && edits && edits.length > 0) {
                this.deps.docs.applyHostAtomicEdits(
                    normalized.bufferPath,
                    edits,
                    authorPeerId,
                );
            }
            return result;
        });
        this.queue = task.catch(() => {});
        return task;
    }
}
