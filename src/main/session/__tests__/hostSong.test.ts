import type { ModuleSchema } from '@modular/core';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import schemasJson from '../../../../crates/modular/schemas.json';
import type { SessionPlaybackCommand } from '../../../shared/sessionTypes';
import { songSlotsOf } from '../../../shared/song/songSlots';
import {
    SONG_PEER_ID,
    songControlSchema,
} from '../../../shared/song/songTypes';
import { closeCompiler } from '../../song/__tests__/songPlayerHarness';
import {
    handleGuestHostMessage,
    type GuestMessageContext,
} from '../guestControlHandler';
import type { ConnectedGuest } from '../hostPeers';
import { handleSongControl, respondSongControl } from '../hostSongRpc';
import { ControlMessageSchema } from '../protocolSchemas';
import { FILE, hostSongSim, type HostSongSim } from './hostSongSim';

const schemas = schemasJson as unknown as ModuleSchema[];

const BUFFER = "bass: $saw('c2')\nlead: $sine('e4')";
const SCENES = {
    drop: "bass: $saw('g1')\npad: $tri('c3')",
    intro: "bass: $saw('a1')",
};
const SCRIPT = `scope('bass');
export async function arrange() {
    await cue('drop', { bars: 4 });
    await cue('intro', { bars: 4 });
}
`;

let current: HostSongSim | null = null;

afterEach(() => {
    current?.dispose();
    current = null;
});
afterAll(closeCompiler);

type RunCommand = Extract<SessionPlaybackCommand, { kind: 'run' }>;

/** The text of each slot of `source`, by name, without the `;` a merge ends it with. */
const slotsOf = (source: string): Record<string, string> =>
    Object.fromEntries(
        [...songSlotsOf(source)].map(([name, slot]) => [
            name,
            slot.sourceText.replace(/\s*;\s*$/, ''),
        ]),
    );

/** The host plays the buffer and the song plays from bar 3, its first cue landed. */
async function playing(): Promise<HostSongSim> {
    const s = hostSongSim({
        guestPeerIds: ['ana', 'bo'],
        initialSource: BUFFER,
        scenes: SCENES,
        schemas,
    });
    current = s;
    await s.start();
    await s.at(2.1);
    expect(await s.song.start(FILE, SCRIPT)).toBeNull();
    await s.at(2.2);
    return s;
}

const songRuns = (s: HostSongSim): RunCommand[] =>
    s.sim.broadcasts.filter(
        (c): c is RunCommand => c.kind === 'run' && c.senderId === SONG_PEER_ID,
    );

function edit(s: HostSongSim, peer: string, search: string, text: string) {
    const doc = s.sim.docText();
    const at = doc.indexOf(search);
    expect(at, `"${search}" in ${doc}`).toBeGreaterThanOrEqual(0);
    s.sim.editAt(peer, at, search.length, text);
}

describe('the song in a session', () => {
    it('plays its cue as a run of the song peer, which every peer lands at the bar it is for', async () => {
        const s = await playing();
        const [first] = songRuns(s);
        expect(first).toMatchObject({
            atBar: 3,
            kind: 'run',
            senderId: SONG_PEER_ID,
            song: { cue: 0, runId: 1 },
        });
        expect(slotsOf(first.source)).toEqual({
            bass: "bass: $saw('g1')",
            lead: "lead: $sine('e4')",
        });
        expect(s.song.state()).toMatchObject({
            owned: ['bass'],
            patchPath: FILE,
            startBar: 3,
            status: 'playing',
        });
        await s.at(6.2);
        const second = songRuns(s)[1];
        expect(second).toMatchObject({ atBar: 7, song: { cue: 1 } });
        expect(second.source).toContain("$saw('a1')");
        expect(s.sim.docText()).toBe(BUFFER);
    });

    it('holds a claim on each attached slot, as Song', async () => {
        const s = await playing();
        expect(s.sim.claimOwners()).toEqual({ 'track:bass': SONG_PEER_ID });
    });

    it("leaves the song's slots out of another peer's run", async () => {
        const s = await playing();
        edit(s, 'ana', "'e4'", "'g4'");
        const run = await s.sim.run('ana', 'NextBar');
        expect(slotsOf(run.source)).toEqual({
            bass: "bass: $saw('g1')",
            lead: "lead: $sine('g4')",
        });
        const plain = await s.sim.run('bo', 'NextBar');
        expect(plain.source).toContain("$saw('g1')");
        expect(s.song.state().detached).toEqual([]);
    });

    it('detaches a slot a guest edits and runs, whose claim moves to the guest', async () => {
        const s = await playing();
        edit(s, 'ana', "'c2'", "'d2'");
        expect(s.sim.claimOwners()).toEqual({
            'track:bass::saw.freq': 'ana',
        });
        const run = await s.sim.run('ana', 'NextBar');
        expect(run.source).toContain("$saw('d2')");
        expect(s.song.state().detached).toEqual(['bass']);
        expect(s.sim.claimOwners()).toEqual({});
        await s.at(6.2);
        const next = songRuns(s)[1];
        expect(next.atBar).toBe(7);
        expect(next.source).toContain("$saw('d2')");
    });

    it('takes a re-attached slot back, playing its cue there at the next bar', async () => {
        const s = await playing();
        edit(s, 'ana', "'c2'", "'d2'");
        await s.sim.run('ana', 'NextBar');
        await s.at(3.5);
        await s.song.reattach(FILE, 'bass');
        expect(s.song.state().detached).toEqual([]);
        expect(s.sim.claimOwners()).toEqual({ 'track:bass': SONG_PEER_ID });
        const back = songRuns(s).at(-1)!;
        expect(back.source).toContain("$saw('g1')");
        expect(back.atBar).toBe(4);
    });

    it('hands its slots back to the buffer on Stop and lets go of its claims', async () => {
        const s = await playing();
        await s.song.stop(FILE, 'NextBar');
        const back = songRuns(s).at(-1)!;
        expect(back.song).toEqual({ runId: 1 });
        expect(slotsOf(back.source)).toEqual(slotsOf(BUFFER));
        expect(s.song.state().status).toBe('stopped');
        expect(s.sim.claimOwners()).toEqual({});
    });

    it('gives a joiner its runs, which carry the song mark', async () => {
        const s = await playing();
        const { lastPlayback, pendingPlayback } = s.sim.joinState();
        const last = pendingPlayback.at(-1) ?? lastPlayback;
        expect(last).toMatchObject({
            senderId: SONG_PEER_ID,
            song: { cue: 0 },
        });
    });
});

describe("a peer's song controls", () => {
    it('play the song script as the shared doc holds it, stop it and re-attach a slot', async () => {
        const s = hostSongSim({
            guestPeerIds: ['ana'],
            files: { 'song.song.ts': SCRIPT },
            initialSource: BUFFER,
            scenes: SCENES,
            schemas,
        });
        current = s;
        await s.start();
        await s.at(2.1);
        const answers: unknown[] = [];
        const responders = new Map<string, (params: unknown) => unknown>();
        const guest = {
            channels: {
                rpc: {
                    respond: (method: string, fn: (p: unknown) => unknown) =>
                        responders.set(method, fn),
                },
            },
        } as unknown as ConnectedGuest;
        respondSongControl(guest, (control) =>
            handleSongControl(s.song, control),
        );
        const ask = async (params: unknown) =>
            answers.push(await responders.get('songControl')!(params));

        await ask({ action: 'run', path: FILE });
        await s.at(2.2);
        expect(s.song.state().status).toBe('playing');
        edit(s, 'ana', "'c2'", "'d2'");
        await s.sim.run('ana', 'NextBar');
        expect(s.song.state().detached).toEqual(['bass']);
        await ask({ action: 'reattach', path: FILE, slot: 'bass' });
        expect(s.song.state().detached).toEqual([]);
        await ask({ action: 'stop', path: FILE, trigger: 'NextBar' });
        expect(s.song.state().status).toBe('stopped');
        expect(answers).toEqual([
            { refusal: null },
            { refusal: null },
            { refusal: null },
        ]);
        expect(() =>
            songControlSchema.parse({ action: 'cue', path: FILE }),
        ).toThrow();
    });

    it('refuse a script that does not compile, a missing one, and any in a session without songs', async () => {
        const s = hostSongSim({
            files: {
                'song.song.ts':
                    'export async function arrange() { await cue(; }',
            },
            guestPeerIds: ['ana'],
            initialSource: BUFFER,
            scenes: SCENES,
            schemas,
        });
        current = s;
        await s.start();
        const run = { action: 'run', path: FILE } as const;
        expect((await handleSongControl(s.song, run)).refusal?.line).toBe(1);
        expect(
            (await handleSongControl(s.song, { ...run, path: 'other.sl' }))
                .refusal?.message,
        ).toBe('other.song.ts could not be read.');
        expect(s.song.state().status).toBe('stopped');
        expect((await handleSongControl(null, run)).refusal).not.toBeNull();
    });
});

describe('the song as peers follow it', () => {
    it('reaches a joiner in its welcome and every guest as it changes', async () => {
        const s = await playing();
        const state = s.song.state();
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
        expect(ctx.emitState).toHaveBeenCalled();
    });

    it('ends at once when the transport stops or another patch plays', async () => {
        const s = await playing();
        s.sim.host.slotClaims.settleCommittedRun(
            'other.sl',
            false,
            'ana',
            [],
            [],
        );
        expect(s.song.state().status).toBe('stopped');
        expect(s.sim.claimOwners()).toEqual({});

        expect(await s.song.start(FILE, SCRIPT)).toBeNull();
        expect(s.song.state().status).toBe('playing');
        s.song.transportStopped();
        expect(s.song.state().status).toBe('stopped');
    });
});

describe('the song as its patch is renamed', () => {
    it('follows the patch, keeping its claims and playing its next cue there', async () => {
        const s = await playing();
        const to = 'beats/song.sl';
        const { docs, playback, slotClaims } = s.sim.host;
        docs.rename(FILE, to);
        playback.remapPath(FILE, to);
        slotClaims.remapClaimsAndLocks(FILE, to);
        s.song.pathMoved(FILE, to);
        expect(s.song.state()).toMatchObject({
            patchPath: to,
            status: 'playing',
        });
        expect(slotClaims.getClaimsSnapshot()[to]).toMatchObject({
            'track:bass': { peerId: SONG_PEER_ID },
        });
        await s.at(6.2);
        const next = songRuns(s).at(-1)!;
        expect(next).toMatchObject({ atBar: 7, song: { cue: 1 } });
        expect(next.bufferPath).toBe(to);
    });
});
