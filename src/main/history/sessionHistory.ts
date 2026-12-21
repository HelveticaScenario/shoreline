import path from 'node:path';
import {
    fromUntitledSessionPath,
    isSessionUntitledPath,
} from '../../shared/sessionPaths';
import type {
    SessionPathRenamedEvent,
    SessionSnapshot,
} from '../../shared/sessionTypes';
import { resolveInsideWorkspace } from '../session/hostWorkspaceFs';
import type { HistoryReader } from './historyAccess';
import type { HistoryRecorder } from './historyRecorder';

/** The name session peer `peerId` goes by in `snapshot`. */
export function peerNameIn(
    snapshot: SessionSnapshot,
    peerId: string,
): string | undefined {
    return peerId === snapshot.selfId
        ? snapshot.selfName
        : snapshot.peers.find((peer) => peer.id === peerId)?.name;
}

/**
 * The session bridge hooks through which a host records every peer's saves
 * and renames into its own histories and serves them to its guests. Paths
 * are relative to the session workspace; on a guest the hooks do nothing.
 */
export function hostHistoryHooks(
    recorder: Pick<
        HistoryRecorder,
        'noteSave' | 'notePathMoved' | 'noteUntitledSaved'
    >,
    local: HistoryReader,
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
    /** `hostPath(rel)`, or null when a link leads it out of the workspace. */
    const readablePath = (rel: string): string | null => {
        const { workspaceRoot } = snapshot();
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
            view: async (rel) => {
                const file = readablePath(rel);
                return file === null ? null : local.view(file);
            },
        } satisfies HistoryReader,
        onFileSaved: (rel: string, content: string, senderId?: string) => {
            const file = hostPath(rel);
            if (file !== null) {
                recorder.noteSave(file, content, senderId);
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
