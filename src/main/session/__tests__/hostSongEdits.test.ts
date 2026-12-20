import type { ModuleSchema } from '@modular/core';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import schemasJson from '../../../../crates/modular/schemas.json';
import { SONG_PEER_ID } from '../../../shared/song/songTypes';
import { closeCompiler } from '../../song/__tests__/songPlayerHarness';
import { guestSongControl } from '../guestSongControl';
import { handleSongControl } from '../hostSongRpc';
import {
    FILE,
    SONG_SCRIPT,
    guestWithScript,
    hostSongSim,
    type HostSongSim,
} from './hostSongSim';

const schemas = schemasJson as unknown as ModuleSchema[];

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
        const guest = guestWithScript(s, SCRIPT);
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
        expect(s.sim.host.docs.getContent(SONG_SCRIPT)).toContain("'drop'");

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
        const guest = guestWithScript(s, SCRIPT);
        guest.edit("'drop'", "'intro'");
        const { refusal } = await handleSongControl(
            s.song,
            guestSongControl(guest.docs, { action: 'run', path: FILE }),
        );
        expect(refusal?.message).toBe(
            `Your latest edits to ${SONG_SCRIPT} have not reached the host; play again.`,
        );
        expect(s.song.state().status).toBe('stopped');
        guest.dispose();
    });

    it('plays at once when the host already holds every edit', async () => {
        const s = await session(20);
        const guest = guestWithScript(s, SCRIPT);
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
