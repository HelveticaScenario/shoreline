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

export async function requestEditorOpen(
    mirror: GuestEditorsMirror,
    relativePath: string,
): Promise<void> {
    const res = (await mirror.transport.sendRpc('openSharedEditor', {
        path: normalizeRelativePath(relativePath),
    })) as OpenEditorsReply;
    applyOpenEditorsReply(mirror, res);
}

/**
 * Asks the host to close a tab. Returns whether the host's user has to decide,
 * which they do when it has unsaved edits.
 */
export async function requestEditorClose(
    mirror: GuestEditorsMirror,
    relativePath: string,
): Promise<boolean> {
    const res = (await mirror.transport.sendRpc('closeSharedEditor', {
        path: normalizeRelativePath(relativePath),
    })) as OpenEditorsReply & { asked: boolean };
    applyOpenEditorsReply(mirror, res);
    return res.asked;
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
