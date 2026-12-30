import type { GuestTransport } from './guestTransport';
import { normalizeRelativePath } from './hostWorkspaceFs';
import type { WorkspaceDocStore } from './workspaceDoc';

/** The guest's mirror of the host's shared editor tabs. */
export interface GuestEditorsMirror {
    openEditors: string[];
    openEditorsRev: number;
    readonly transport: GuestTransport;
    readonly docs: WorkspaceDocStore;
    emitState: () => void;
}

type OpenEditorsReply = { openEditors: string[]; openEditorsRev: number };

/** Takes the host's tab list from an RPC reply unless a newer one already arrived. */
function applyOpenEditorsReply(
    mirror: GuestEditorsMirror,
    reply: OpenEditorsReply,
): void {
    if (reply.openEditorsRev > mirror.openEditorsRev) {
        mirror.openEditorsRev = reply.openEditorsRev;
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
    })) as OpenEditorsReply;
    applyOpenEditorsReply(mirror, res);
}

/**
 * Asks the host for a new untitled buffer and seeds the local doc from the
 * host's state in the reply, never from `content`, so every edit the creator
 * makes builds on the same Yjs items the host and other guests hold.
 */
export async function requestUntitledBuffer(
    mirror: GuestEditorsMirror,
    content: string,
): Promise<{ path: string }> {
    const res = (await mirror.transport.sendRpc('createUntitled', {
        content,
    })) as OpenEditorsReply & {
        id: string;
        path: string;
        state: string;
    };
    mirror.docs.ensureDoc(
        res.path,
        undefined,
        new Uint8Array(Buffer.from(res.state, 'base64')),
    );
    mirror.docs.setId(res.path, res.id);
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
    })) as { id: string; path: string; savedContent: string };
    const { id, path, savedContent } = res;
    mirror.docs.rename(normalizeRelativePath(untitledPath), path);
    mirror.docs.setId(path, id);
    mirror.docs.markSaved(path, savedContent);
    return { path, savedContent };
}
