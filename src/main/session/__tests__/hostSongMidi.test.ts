import type { ModuleSchema } from '@modular/core';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import schemasJson from '../../../../crates/modular/schemas.json';
import type { SessionPlaybackCommand } from '../../../shared/sessionTypes';
import type { SongMidiEvent } from '../../../shared/song/songMidi';
import {
    SONG_PEER_ID,
    type SongControl,
    type SongControlResult,
} from '../../../shared/song/songTypes';
import { closeCompiler, settle } from '../../song/__tests__/songPlayerHarness';
import { SongMidiInput } from '../../song/songMidiInput';
import { sessionSongControls } from '../../song/songSessionControls';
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
    drop: "bass: $saw('g1')",
    intro: "bass: $saw('a1')",
};
const SCRIPT = `scope('bass');
midi.note(36).onPress(() => queue('drop', { on: 'nextBar' }));
export async function arrange() {
    await cue('intro', { bars: 16 });
}
`;

let current: HostSongSim | null = null;

afterEach(() => {
    current?.dispose();
    current = null;
});
afterAll(closeCompiler);

type RunCommand = Extract<SessionPlaybackCommand, { kind: 'run' }>;

/** The bar and scene note of each of the song's runs. */
const songRuns = (s: HostSongSim): [number | undefined, string][] =>
    s.sim.broadcasts
        .filter(
            (c): c is RunCommand =>
                c.kind === 'run' && c.senderId === SONG_PEER_ID,
        )
        .map((run) => [
            run.atBar,
            /bass: \$saw\('([^']*)'\)/.exec(run.source)?.[1] ?? '?',
        ]);

/** A press of note `number` on a guest's pads, stamped with session bar `bar`. */
const press = (bar: number, number = 36): SongMidiEvent => ({
    bar,
    channel: 1,
    device: 'Pads',
    kind: 'press',
    number,
    value: 100,
});

/** Answers guest `songControl` requests as the host's RPC does. */
function guestAsks(s: HostSongSim) {
    let responder: ((params: unknown) => Promise<unknown>) | null = null;
    const guest = {
        channels: {
            rpc: {
                respond: (
                    _method: string,
                    fn: (params: unknown) => Promise<unknown>,
                ) => {
                    responder = fn;
                },
            },
        },
    } as unknown as ConnectedGuest;
    respondSongControl(guest, (control) => handleSongControl(s.song, control));
    return async (control: SongControl) => {
        expect(await responder!(control)).toEqual({ refusal: null });
        await settle();
    };
}

/** The host plays the buffer and the song plays `intro` from bar 3. */
async function playing(script = SCRIPT): Promise<HostSongSim> {
    const s = hostSongSim({
        guestPeerIds: ['ana', 'bo'],
        initialSource: BUFFER,
        scenes: SCENES,
        schemas,
    });
    current = s;
    await s.start();
    await s.at(2.1);
    expect(await s.song.start(FILE, script)).toBeNull();
    await s.at(2.2);
    expect(songRuns(s)).toEqual([[3, 'a1']]);
    return s;
}

describe("a guest's MIDI controller driving the host's song", () => {
    it("launches at the host's next bar after the press", async () => {
        const s = await playing();
        const ask = guestAsks(s);
        await s.at(4.3);
        await ask({ action: 'midi', event: press(4.3) });
        expect(songRuns(s)).toEqual([
            [3, 'a1'],
            [5, 'g1'],
        ]);
    });

    it('launches a press that arrives too late for its bar at the next one it can reach', async () => {
        const s = await playing();
        const ask = guestAsks(s);
        await s.at(4.97);
        await ask({ action: 'midi', event: press(4.3) });
        expect(songRuns(s).at(-1)).toEqual([6, 'g1']);
    });

    it("hears the host's own controller through the same control", async () => {
        const s = await playing();
        await s.at(5.5);
        await handleSongControl(s.song, { action: 'midi', event: press(5.5) });
        await settle();
        expect(songRuns(s).at(-1)).toEqual([6, 'g1']);
    });

    it('drops an event no binding matches, and one for a binding a reload dropped', async () => {
        const s = await playing();
        const ask = guestAsks(s);
        await s.at(4.3);
        await ask({ action: 'midi', event: press(4.3, 37) });
        await ask({
            action: 'midi',
            event: { ...press(4.3), kind: 'change', value: 64 },
        });
        expect(songRuns(s)).toHaveLength(1);
        expect(
            await s.song.start(FILE, SCRIPT.replace('note(36)', 'note(38)')),
        ).toBeNull();
        await settle();
        expect(s.song.state().midi).toEqual([{ kind: 'note', number: 38 }]);
        await s.at(5.4);
        const reloaded = songRuns(s).length;
        await ask({ action: 'midi', event: press(5.4) });
        expect(songRuns(s)).toHaveLength(reloaded);
        await ask({ action: 'midi', event: press(5.4, 38) });
        expect(songRuns(s).at(-1)).toEqual([6, 'g1']);
    });

    it('drops events once the song stopped', async () => {
        const s = await playing();
        const ask = guestAsks(s);
        s.song.transportStopped();
        expect(s.song.state().midi).toEqual([]);
        const runs = songRuns(s).length;
        await s.at(4.3);
        await ask({ action: 'midi', event: press(4.3) });
        expect(songRuns(s)).toHaveLength(runs);
    });
});

describe("the song's bindings as guests follow them", () => {
    it('reach a joiner in its welcome and every guest as they change, whose inputs listen to them', async () => {
        const s = await playing();
        const bindings = [{ kind: 'note', number: 36 }];
        expect(s.song.state().midi).toEqual(bindings);
        expect(s.states.at(-1)?.midi).toEqual(bindings);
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
            song: s.song.state(),
            t0: 0,
            t1: 0,
            type: 'welcome',
        });
        expect(welcome.type === 'welcome' && welcome.song?.midi).toEqual(
            bindings,
        );

        const ctx = {
            emitState: vi.fn(),
            song: undefined,
            status: 'connected',
        } as unknown as GuestMessageContext;
        const sent: SongControl[] = [];
        const guestSong = sessionSongControls({
            filePath: (rel) => `/guest/${rel}`,
            relPath: () => null,
            session: {
                getSnapshot: () => ({ song: ctx.song }),
                isConnected: () => true,
                songControl: async (
                    control: SongControl,
                ): Promise<SongControlResult> => {
                    sent.push(control);
                    return handleSongControl(s.song, control);
                },
            },
        })()!;
        let emit: ((event: SongMidiEvent) => void) | null = null;
        const synth = {
            listenSongMidi: (callback: (event: SongMidiEvent) => void) => {
                emit = callback;
            },
            setSongMidiBindings: vi.fn(),
        };
        const input = new SongMidiInput({
            midi: (event) => guestSong.midi(event),
            synth,
        });
        const follow = () => {
            handleGuestHostMessage(
                ctx,
                ControlMessageSchema.parse({
                    state: s.states.at(-1),
                    type: 'songState',
                }),
            );
            input.follow(guestSong.state());
        };
        follow();
        expect(synth.setSongMidiBindings).toHaveBeenLastCalledWith(bindings);

        await s.at(4.3);
        emit!(press(4.3));
        await settle();
        expect(sent).toEqual([{ action: 'midi', event: press(4.3) }]);
        expect(songRuns(s).at(-1)).toEqual([5, 'g1']);

        s.song.transportStopped();
        follow();
        expect(synth.setSongMidiBindings).toHaveBeenLastCalledWith([]);
    });
});
