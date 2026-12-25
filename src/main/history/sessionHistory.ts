import path from 'node:path';
import {
    fromUntitledSessionPath,
    isSessionUntitledPath,
} from '../../shared/sessionPaths';
import type {
    SessionPathRenamedEvent,
    SessionPlaybackRunResult,
    SessionSnapshot,
} from '../../shared/sessionTypes';
import { resolveInsideWorkspace } from '../session/hostWorkspaceFs';
import type { HistoryMarker } from './historyAccess';
import type { HistoryRecorder } from './historyRecorder';

/** The longest a star waits for the host's window to submit a committed run. */
const SUBMIT_WAIT_MS = 2_000;

/** The name of peer `peerId` in the session `snapshot` is of, or undefined outside one. */
export function peerNameIn(
    snapshot: SessionSnapshot,
    peerId: string | null,
): string | undefined {
    if (snapshot.status === 'disconnected') {
        return undefined;
    }
    return peerId === snapshot.selfId
        ? snapshot.selfName
        : snapshot.peers.find(({ id }) => id === peerId)?.name;
}

/**
 * The session bridge hooks through which a host follows every peer's saves
 * and renames in its own histories and serves them to its guests. Paths
 * are relative to the session workspace; on a guest the hooks do nothing.
 */
export function hostHistoryHooks(
    recorder: Pick<
        HistoryRecorder,
        | 'nextSubmission'
        | 'notePathMoved'
        | 'noteStarting'
        | 'noteUntitledSaved'
    >,
    local: HistoryMarker,
    snapshot: () => SessionSnapshot,
) {
    /** `rel` in the host's workspace, or null unless this app hosts. */
    const hostPath = (rel: string): string | null => {
        const { role, workspaceRoot } = snapshot();
        return role === 'host' &&
            workspaceRoot !== null &&
            !isSessionUntitledPath(rel)
            ? path.join(workspaceRoot, ...rel.split('/'))
            : null;
    };
    /**
     * What names the patch at `rel` in the histories, or null when a link
     * leads it out of the workspace.
     */
    const readablePath = (rel: string): string | null => {
        const { role, workspaceRoot } = snapshot();
        const untitled = fromUntitledSessionPath(rel);
        if (untitled !== null) {
            return role === 'host' ? untitled : null;
        }
        const file = hostPath(rel);
        if (file === null || workspaceRoot === null) {
            return null;
        }
        try {
            resolveInsideWorkspace(workspaceRoot, rel);
            return file;
        } catch {
            return null;
        }
    };
    return {
        history: {
            source: async (rel, id) => {
                const file = readablePath(rel);
                return file === null ? null : local.source(file, id);
            },
            star: async (rel, bufferText, by) => {
                const file = readablePath(rel);
                return file === null
                    ? { star: 'none', unplayed: false }
                    : local.star(file, bufferText, by);
            },
            tag: async (rel, edit, by) => {
                const file = readablePath(rel);
                if (file !== null) {
                    await local.tag(file, edit, by);
                }
            },
            view: async (rel) => {
                const file = readablePath(rel);
                return file === null ? null : local.view(file);
            },
        } satisfies HistoryMarker,
        /** Notes a run of the buffer at `rel` that guests may still be preparing. */
        onRunStarting: (
            rel: string,
            run: Promise<SessionPlaybackRunResult>,
        ) => {
            const file = fromUntitledSessionPath(rel) ?? hostPath(rel);
            if (file !== null) {
                recorder.noteStarting(
                    file,
                    run.then((result) =>
                        // The host's window then hands it to the engine.
                        result.kind === 'cancelled'
                            ? undefined
                            : recorder.nextSubmission(SUBMIT_WAIT_MS),
                    ),
                );
            }
        },
        onPathRenamed: ({ newPath, oldPath }: SessionPathRenamedEvent) => {
            const from = hostPath(oldPath);
            const to = hostPath(newPath);
            const untitled = fromUntitledSessionPath(oldPath);
            if (untitled !== null && to !== null) {
                recorder.noteUntitledSaved(untitled, to);
            }
            if (from !== null && to !== null) {
                recorder.notePathMoved(from, to);
            }
        },
    };
}
