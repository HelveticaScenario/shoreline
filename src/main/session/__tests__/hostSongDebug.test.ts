import type { ModuleSchema } from '@modular/core';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import schemasJson from '../../../../crates/modular/schemas.json';
import type { SessionPlaybackCommand } from '../../../shared/sessionTypes';
import { songLines } from '../../../shared/song/songLines';
import { SONG_PEER_ID } from '../../../shared/song/songTypes';
import { closeCompiler, settle } from '../../song/__tests__/songPlayerHarness';
import {
    handleGuestHostMessage,
    type GuestMessageContext,
} from '../guestControlHandler';
import { guestSongControl } from '../guestSongControl';
import type { ConnectedGuest } from '../hostPeers';
import { handleSongControl, respondSongControl } from '../hostSongRpc';
import { ControlMessageSchema } from '../protocolSchemas';
import {
    FILE,
    guestWithScript,
    hostSongSim,
    SONG_SCRIPT,
    type HostSongSim,
} from './hostSongSim';

const schemas = schemasJson as unknown as ModuleSchema[];

const BUFFER = "bass: $saw('c2')\nlead: $sine('e4')";
const SCENES = {
    a: "bass: $saw('a1')",
    b: "bass: $saw('b1')",
    c: "bass: $saw('c3')",
};
/** Cue `a` is on line 3, `b` on line 4, `c` on line 5. */
const SCRIPT = `scope('bass');
export async function arrange() {
    await cue('a', { bars: 4 });
    await cue('b', { bars: 4 });
    await cue('c', { bars: 4 });
}
`;

let current: HostSongSim | null = null;

afterEach(() => {
    current?.dispose();
    current = null;
});
afterAll(closeCompiler);

type RunCommand = Extract<SessionPlaybackCommand, { kind: 'run' }>;

/** The song's runs as [session bar, bass note]. */
const songRuns = (s: HostSongSim) =>
    s.sim.broadcasts
        .filter(
            (c): c is RunCommand =>
                c.kind === 'run' && c.senderId === SONG_PEER_ID,
        )
        .map(({ atBar, source }) => [
            atBar,
            /\$saw\('([^']*)'/.exec(source)?.[1],
        ]);

async function session(editsWaitMs?: number) {
    const s = hostSongSim({
        editsWaitMs,
        guestPeerIds: ['ana', 'bo'],
        initialSource: BUFFER,
        scenes: SCENES,
        schemas,
    });
    current = s;
    await s.start();
    await s.at(2.1);
    return s;
}

/** A guest's `songControl` requests as the host answers them. */
function guestAsking(s: HostSongSim) {
    const responders = new Map<string, (params: unknown) => unknown>();
    const guest = {
        channels: {
            rpc: {
                respond: (method: string, fn: (p: unknown) => unknown) =>
                    responders.set(method, fn),
            },
        },
    } as unknown as ConnectedGuest;
    respondSongControl(guest, (control) => handleSongControl(s.song, control));
    return (params: unknown) => responders.get('songControl')!(params);
}

describe("guests' debugger controls", () => {
    it("hold and step the host's song, every peer seeing the held line", async () => {
        const s = await session();
        const ask = guestAsking(s);
        expect(await s.song.start(FILE, SCRIPT)).toBeNull();
        await s.at(2.2);
        await s.at(3.5);
        expect(
            await ask({ action: 'hold', path: FILE, trigger: 'NextBar' }),
        ).toEqual({ refusal: null });
        await s.at(4.2);
        expect(s.states.at(-1)).toMatchObject({
            cue: { at: 0, line: 3 },
            held: true,
        });
        await s.at(10.5);
        expect(songRuns(s)).toEqual([[3, 'a1']]);
        expect(
            await ask({ action: 'step', path: FILE, trigger: 'NextBar' }),
        ).toEqual({ refusal: null });
        await settle();
        await s.at(11.2);
        expect(songRuns(s).at(-1)).toEqual([11, 'b1']);
        expect(s.states.at(-1)).toMatchObject({
            cue: { at: 4, line: 4 },
            held: true,
        });
        expect(s.states.at(-1)).toEqual(s.song.state());
        await ask({ action: 'resume', path: FILE, trigger: 'NextBeat' });
        await s.at(14.6);
        expect(songRuns(s).at(-1)).toEqual([15.5, 'c3']);
    });

    it('reach a joiner that comes while the song is held', async () => {
        const s = await session();
        expect(await s.song.start(FILE, SCRIPT)).toBeNull();
        await s.at(2.2);
        await s.at(3.5);
        await s.song.stepping.hold(FILE, 'NextBar');
        await s.at(5);
        const state = s.song.state();
        expect(state.held).toBe(true);
        const welcome = ControlMessageSchema.parse({
            assignedColor: '#fff',
            assignedPeerId: 'ana',
            clock: s.sim.joinState().clock,
            fileTree: [],
            hostId: 'host',
            hostName: 'Hal',
            lastPlayback: null,
            manifest: [],
            peers: [],
            song: state,
            t0: 0,
            t1: 0,
            type: 'welcome',
        });
        expect(welcome.type === 'welcome' && welcome.song).toEqual(state);
        const ctx = {
            emitState: vi.fn(),
            song: undefined,
            status: 'connected',
        } as unknown as GuestMessageContext;
        handleGuestHostMessage(
            ctx,
            ControlMessageSchema.parse({ state, type: 'songState' }),
        );
        expect(ctx.song).toEqual(state);
    });
});

describe("a guest's Run from Cursor", () => {
    it('plays the line in the script with the edits the guest made just before it', async () => {
        const s = await session();
        const guest = guestWithScript(s, SCRIPT);
        guest.edit("cue('c'", "cue('a'");
        let answered = false;
        const answer = handleSongControl(
            s.song,
            guestSongControl(guest.docs, {
                action: 'seek',
                line: 5,
                lines: songLines(guest.text()),
                path: FILE,
            }),
        ).then((result) => {
            answered = true;
            return result;
        });
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(answered).toBe(false);
        guest.deliver();
        expect(await answer).toEqual({ refusal: null });
        await s.at(2.2);
        expect(songRuns(s)).toEqual([[3, 'a1']]);
        await s.at(3);
        expect(s.song.state()).toMatchObject({ cue: { at: 8, line: 5 } });
        guest.dispose();
    });

    it("finds the guest's line in the host's script after edits the guest has not seen", async () => {
        const s = await session();
        const ana = guestWithScript(s, SCRIPT);
        const bo = guestWithScript(s, SCRIPT);
        bo.edit("scope('bass');", "// intro\n// verse\nscope('bass');");
        bo.deliver();
        const seek = (line: number) =>
            handleSongControl(
                s.song,
                guestSongControl(ana.docs, {
                    action: 'seek',
                    line,
                    lines: songLines(ana.text()),
                    path: FILE,
                }),
            );
        expect(await seek(5)).toEqual({ refusal: null });
        await s.at(2.2);
        await s.at(3);
        expect(s.song.state()).toMatchObject({ cue: { at: 8, line: 7 } });
        bo.edit("cue('b'", "cue('c'");
        bo.deliver();
        expect((await seek(4)).refusal?.message).toBe(
            'Line 4 changed on the host meanwhile; Run from Cursor again.',
        );
        expect((await seek(2)).refusal?.message).toBe(
            'The song never plays a cue or queue on line 2.',
        );
        ana.dispose();
        bo.dispose();
    });

    it('is refused when the edits do not reach the host in time', async () => {
        const s = await session(20);
        const guest = guestWithScript(s, SCRIPT);
        guest.edit("cue('c'", "cue('a'");
        const { refusal } = await handleSongControl(
            s.song,
            guestSongControl(guest.docs, {
                action: 'seek',
                line: 5,
                lines: songLines(guest.text()),
                path: FILE,
            }),
        );
        expect(refusal?.message).toBe(
            `Your latest edits to ${SONG_SCRIPT} have not reached the host; play again.`,
        );
        expect(s.song.state().status).toBe('stopped');
        guest.dispose();
    });
});
