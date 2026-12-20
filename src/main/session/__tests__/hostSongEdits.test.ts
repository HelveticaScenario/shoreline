import type { ModuleSchema } from '@modular/core';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import schemasJson from '../../../../crates/modular/schemas.json';
import { SONG_PEER_ID } from '../../../shared/song/songTypes';
import { closeCompiler } from '../../song/__tests__/songPlayerHarness';
import { guestSongControl } from '../guestSongControl';
import { handleSongControl } from '../hostSongRpc';
import { WorkspaceDocStore } from '../workspaceDoc';
import { FILE, hostSongSim, type HostSongSim } from './hostSongSim';

const schemas = schemasJson as unknown as ModuleSchema[];

const SONG = 'song.song.ts';
const BUFFER = "bass: $saw('c2')\nlead: $sine('e4')";
const SCENES = {
    drop: "bass: $saw('g1')",
    intro: "bass: $saw('a1')",
};
const SCRIPT = `scope('bass');
export async function arrange() {
    await cue('drop', { bars: 4 });
}
`;

let current: HostSongSim | null = null;

afterEach(() => {
    current?.dispose();
    current = null;
});
afterAll(closeCompiler);

/**
 * A guest of the host in `s` with the song script open: its edits go to the
 * host only when the test delivers them.
 */
function guestWithScript(s: HostSongSim) {
    const host = s.sim.host.docs;
    host.ensureDoc(SONG, SCRIPT);
    const outbox: Uint8Array[] = [];
    const docs = new WorkspaceDocStore({
        onNetworkUpdate: (_path, update) => outbox.push(update),
        onRendererUpdate: () => {},
    });
    docs.applyRemoteUpdate(SONG, host.encodeState(SONG)!, true);
    const pane = new Y.Doc();
    Y.applyUpdate(pane, docs.encodeState(SONG)!);
    pane.on('update', (update: Uint8Array) =>
        docs.applyLocalRendererUpdate(SONG, update),
    );
    return {
        docs,
        /** Replaces `search` with `text` in the guest's pane. */
        edit(search: string, text: string) {
            const content = pane.getText('content');
            const at = content.toJSON().indexOf(search);
            expect(at).toBeGreaterThanOrEqual(0);
            pane.transact(() => {
                content.delete(at, search.length);
                content.insert(at, text);
            });
        },
        /** Hands the host every edit on its way. */
        deliver() {
            for (const update of outbox.splice(0)) {
                host.applyRemoteUpdate(SONG, update, false, 'ana');
            }
        },
        dispose() {
            pane.destroy();
            docs.dispose();
        },
    };
}

async function session(editsWaitMs?: number) {
    const s = hostSongSim({
        editsWaitMs,
        guestPeerIds: ['ana'],
        initialSource: BUFFER,
        scenes: SCENES,
        schemas,
    });
    current = s;
    await s.start();
    await s.at(2.1);
    return s;
}

describe("a guest's Play", () => {
    it('plays the script with the edits the guest made just before it', async () => {
        const s = await session();
        const guest = guestWithScript(s);
        guest.edit("'drop'", "'intro'");
        let answered = false;
        const answer = handleSongControl(
            s.song,
            guestSongControl(guest.docs, { action: 'run', path: FILE }),
        ).then((result) => {
            answered = true;
            return result;
        });
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(answered).toBe(false);
        expect(s.sim.host.docs.getContent(SONG)).toContain("'drop'");

        guest.deliver();
        expect(await answer).toEqual({ refusal: null });
        await s.at(2.2);
        const cue = s.sim.broadcasts.find(
            (c) => c.kind === 'run' && c.senderId === SONG_PEER_ID,
        );
        expect(cue?.kind === 'run' && cue.source).toContain("$saw('a1')");
        guest.dispose();
    });

    it('is refused when the edits do not reach the host in time, and nothing plays', async () => {
        const s = await session(20);
        const guest = guestWithScript(s);
        guest.edit("'drop'", "'intro'");
        const { refusal } = await handleSongControl(
            s.song,
            guestSongControl(guest.docs, { action: 'run', path: FILE }),
        );
        expect(refusal?.message).toBe(
            `Your latest edits to ${SONG} have not reached the host; play again.`,
        );
        expect(s.song.state().status).toBe('stopped');
        guest.dispose();
    });

    it('plays at once when the host already holds every edit', async () => {
        const s = await session(20);
        const guest = guestWithScript(s);
        guest.edit("'drop'", "'intro'");
        guest.deliver();
        const control = guestSongControl(guest.docs, {
            action: 'run',
            path: FILE,
        });
        expect(control).toMatchObject({ seen: expect.any(String) });
        expect(await handleSongControl(s.song, control)).toEqual({
            refusal: null,
        });
        expect(s.song.state().status).toBe('playing');
        guest.dispose();
    });
});
