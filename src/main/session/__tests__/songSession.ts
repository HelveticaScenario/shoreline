/** A session over one song: who is in it, what each is told, and their typing. */
import { vi } from 'vitest';
import * as Y from 'yjs';
import type {
    SessionNotice,
    SessionPlaybackCommand,
} from '../../../shared/sessionTypes';
import type { SessionManager } from '../sessionManager';
import { letIn, member, startSession } from './sessionMembers';

export const SONG = "bass: $saw('c2')\nlead: $sine('e4')\n";

/** An app that keeps what it is told. */
export const listener = () => ({
    onFileSaved: vi.fn<(file: string, content: string) => void>(),
    onNotice: vi.fn<(notice: SessionNotice) => void>(),
    onPathRenamed: vi.fn<() => void>(),
    onPlaybackCommand: vi.fn<(command: SessionPlaybackCommand) => void>(),
});

/** Someone in the session. */
export type Member = ReturnType<typeof member<ReturnType<typeof listener>>>;

/** A host sharing its workspace, and a guest it let in. */
export async function session(): Promise<{ guest: Member; host: Member }> {
    const host = await startSession(listener());
    const guest = member('Guest', listener());
    await letIn(host, [guest]);
    return { guest, host };
}

/** `peer` makes `edit` in `file`, as its renderer sends it. */
export function editText(
    peer: SessionManager,
    file: string,
    edit: (text: Y.Text) => void,
): void {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, peer.getDocState(file)!);
    const before = Y.encodeStateVector(doc);
    edit(doc.getText('content'));
    peer.applyLocalYjsUpdate(
        file,
        Y.encodeStateAsUpdate(doc, before),
        'typing',
    );
}

/** `peer` types `text` at the start of `file`. */
export const typeAtStart = (
    peer: SessionManager,
    file: string,
    text: string,
): void => editText(peer, file, (content) => content.insert(0, text));
