import type { GuestTransport } from './guestTransport';
import { normalizeRelativePath } from './hostWorkspaceFs';
import type { WorkspaceDocStore } from './workspaceDoc';

/** The guest's mirror of the host's shared editor tabs. */
export interface GuestEditorsMirror {
    openEditors: string[];
    openEditorsRev: number;
    readonly transport: GuestTransport;
    readonly docs: WorkspaceDocStore;
    emitState: (treeChanged?: boolean) => void;
}

type OpenEditorsReply = { openEditors?: string[]; openEditorsRev?: number };

/** Takes the host's tab list from an RPC reply unless a newer one already arrived. */
function applyOpenEditorsReply(
    mirror: GuestEditorsMirror,
    reply: OpenEditorsReply,
): void {
    if (
        reply.openEditors &&
        (reply.openEditorsRev === undefined ||
            reply.openEditorsRev > mirror.openEditorsRev)
    ) {
        if (reply.openEditorsRev !== undefined) {
            mirror.openEditorsRev = reply.openEditorsRev;
        }
        mirror.openEditors = [...reply.openEditors];
        mirror.emitState();
    }
}

export async function requestEditorTabChange(
    mirror: GuestEditorsMirror,
    method: 'openSharedEditor' | 'closeSharedEditor',
    relativePath: string,
): Promise<void> {
    const res = (await mirror.transport.sendRpc(method, {
        path: normalizeRelativePath(relativePath),
    })) as OpenEditorsReply | null;
    if (res) {
        applyOpenEditorsReply(mirror, res);
    }
}

export async function requestUntitledBuffer(
    mirror: GuestEditorsMirror,
    content: string,
): Promise<{ path: string }> {
    const res = (await mirror.transport.sendRpc('createUntitled', {
        content,
    })) as OpenEditorsReply & { path: string };
    // Seed local Y.Doc immediately (Host also pushed SyncStep2 & subscribed openFiles)
    // so the creator can start typing without losing initial keystrokes.
    mirror.docs.ensureDoc(res.path, content);
    applyOpenEditorsReply(mirror, res);
    return { path: res.path };
}

export async function requestPromoteUntitled(
    mirror: GuestEditorsMirror,
    untitledPath: string,
    filePath: string,
    content: string,
): Promise<{ path: string; savedContent: string }> {
    const res = (await mirror.transport.sendRpc('promoteUntitled', {
        content,
        filePath: normalizeRelativePath(filePath),
        untitledPath: normalizeRelativePath(untitledPath),
    })) as { path: string; savedContent: string };
    mirror.docs.rename(normalizeRelativePath(untitledPath), res.path);
    mirror.docs.markSaved(res.path, res.savedContent);
    return res;
}
