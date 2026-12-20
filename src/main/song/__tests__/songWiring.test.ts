import { describe, expect, test, vi } from 'vitest';
import type {
    DslExecuteRequest,
    DSLExecuteResult,
} from '../../../shared/ipcTypes';
import type { SessionSnapshot } from '../../../shared/sessionTypes';
import type { SongMidiEvent } from '../../../shared/song/songMidi';
import { STOPPED_SONG } from '../../../shared/song/songTypes';
import type { HistoryReader } from '../../history/historyAccess';
import type { SongControls } from '../songIpc';
import type { SongPlayerHost } from '../songActive';

const fake = vi.hoisted(() => ({
    host: null as unknown as SongPlayerHost,
    patchPath: null as string | null,
    landed: vi.fn(),
    stopNow: vi.fn(),
    moved: vi.fn(),
    midi: vi.fn(),
}));
vi.mock('../songSupervisor', () => ({
    SongSupervisor: class {
        shutdown() {}
    },
}));
vi.mock('../songPlayer', () => ({
    SongPlayer: class {
        constructor(host: SongPlayerHost) {
            fake.host = host;
        }
        get patchPath() {
            return fake.patchPath;
        }
        overlay(request: DslExecuteRequest) {
            return {
                landed: fake.landed,
                request: { ...request, source: `${request.source}+song` },
            };
        }
        stopNow = fake.stopNow;
        moved = fake.moved;
        midi = fake.midi;
        state = () => STOPPED_SONG;
    },
}));

import { createSongWiring } from '../songWiring';

const SONG_PATCH = '/ws/acid.sl';

/** A language server stand-in whose methods read its own fields, as the supervisor's do. */
class FakeLsp {
    readonly contexts = new Map<string, unknown>();
    updateSongContext(context: { songUri: string }): void {
        this.contexts.set(context.songUri, context);
    }
    forgetSongContext(songUri: string): void {
        this.contexts.delete(songUri);
    }
}

function wiring(
    lsp: FakeLsp | null = null,
    session: () => SongControls | null = () => null,
    shown: HistoryReader = { source: vi.fn(), view: vi.fn(async () => null) },
) {
    fake.patchPath = SONG_PATCH;
    fake.landed.mockClear();
    fake.stopNow.mockClear();
    const latestRun = vi.fn((sourceId: string | null) =>
        sourceId === 'tab-1' ? { snapshots: new Map(), source: 'x' } : null,
    );
    const synth = {
        getTransportState: vi.fn() as never,
        listenSongMidi: vi.fn(),
        setSongMidiBindings: vi.fn(),
    };
    const songs = createSongWiring({
        compile: vi.fn(),
        execute: vi.fn(),
        history: { source: vi.fn(), view: vi.fn() } as never,
        ledger: { latestRun },
        lsp: lsp ?? {
            forgetSongContext: vi.fn(),
            updateSongContext: vi.fn(),
        },
        publish: vi.fn(),
        readPatch: vi.fn(async () => ''),
        returns: { returnPoint: () => null },
        session,
        shownHistory: () => shown,
        synth,
        validate: vi.fn(),
    });
    return { songs, synth };
}

const ran =
    (result: DSLExecuteResult) =>
    async (request: DslExecuteRequest): Promise<DSLExecuteResult> => {
        ran.last = request;
        return result;
    };
ran.last = null as DslExecuteRequest | null;

describe('the song wiring of buffer runs', () => {
    test("plays a buffer run of the song's patch as the song lets it, and detaches once it landed", async () => {
        const { songs } = wiring();
        await songs.execute(
            { filePath: SONG_PATCH, source: 'mine', sourceId: 'tab-1' },
            ran({ success: true }),
        );
        expect(ran.last?.source).toBe('mine+song');
        expect(fake.landed).toHaveBeenCalledTimes(1);
        expect(fake.stopNow).not.toHaveBeenCalled();
        expect(fake.host.sourceIdOf(SONG_PATCH)).toBe('tab-1');
        expect(fake.host.playing(SONG_PATCH)?.source).toBe('x');
    });

    test('a run that fails changes nothing', async () => {
        const { songs } = wiring();
        await songs.execute(
            { filePath: '/ws/other.sl', source: 'b', sourceId: 'tab-2' },
            ran({ errorMessage: 'no', success: false }),
        );
        await songs.execute(
            { source: 'untitled', sourceId: 'tab-3' },
            ran({ errorMessage: 'no', success: false }),
        );
        expect(fake.stopNow).not.toHaveBeenCalled();
        expect(fake.landed).not.toHaveBeenCalled();
    });

    test('a run of another patch, or of an untitled buffer, ends the song once it plays', async () => {
        const { songs } = wiring();
        await songs.execute(
            { filePath: '/ws/other.sl', source: 'b', sourceId: 'tab-2' },
            ran({ success: true }),
        );
        expect(fake.stopNow).toHaveBeenCalledTimes(1);
        await songs.execute(
            { source: 'untitled', sourceId: 'tab-3' },
            ran({ success: true }),
        );
        expect(fake.stopNow).toHaveBeenCalledTimes(2);
    });

    test("the song's own runs neither detach nor end it", async () => {
        const { songs } = wiring();
        await songs.execute(
            {
                filePath: SONG_PATCH,
                song: { cue: 0, runId: 1 },
                source: 'cue',
                sourceId: 'tab-1',
            },
            ran({ success: true }),
        );
        expect(fake.landed).not.toHaveBeenCalled();
        expect(fake.stopNow).not.toHaveBeenCalled();
    });

    test('a moved patch keeps the buffer its runs play as, and the song follows it', async () => {
        const { songs } = wiring();
        await songs.execute(
            { filePath: SONG_PATCH, source: 'mine', sourceId: 'tab-1' },
            ran({ success: true }),
        );
        songs.pathMoved('/ws', '/music');
        expect(fake.host.sourceIdOf('/music/acid.sl')).toBe('tab-1');
        expect(fake.host.sourceIdOf(SONG_PATCH)).toBe(SONG_PATCH);
        expect(fake.moved).toHaveBeenCalledWith('/ws', '/music');
    });
});

describe('the song wiring of the language server', () => {
    test('a shown song script reaches the server, and a hidden one leaves it', async () => {
        const lsp = new FakeLsp();
        const { songs } = wiring(lsp);
        const handlers = new Map<string, (...args: unknown[]) => unknown>();
        songs.registerIpc(((channel: string, handler: never) =>
            handlers.set(channel, handler)) as never);
        await handlers.get('SONG_SHOW')!(SONG_PATCH, true);
        await vi.waitFor(() => expect(lsp.contexts.size).toBe(1));
        await handlers.get('SONG_SHOW')!(SONG_PATCH, false);
        expect(lsp.contexts.size).toBe(0);
    });
});

describe('the song wiring of cue previews', () => {
    test("composes a guest's preview from the host's history and song", async () => {
        const shown: HistoryReader = {
            source: async (_path, id) =>
                id === 'node-1' ? "bass: $saw('g1')\n" : null,
            view: async () =>
                ({ rows: [{ id: 'node-1', scenes: ['drop'] }] }) as never,
        };
        const session = {
            state: () => ({
                ...STOPPED_SONG,
                owned: ['bass'],
                patchPath: SONG_PATCH,
                status: 'playing',
            }),
        } as unknown as SongControls;
        const { songs } = wiring(null, () => session, shown);
        const handlers = new Map<string, (...args: unknown[]) => unknown>();
        songs.registerIpc(((channel: string, handler: never) =>
            handlers.set(channel, handler)) as never);
        const preview = handlers.get('SONG_PREVIEW')!;
        expect(await preview(SONG_PATCH, 'drop', '')).toEqual({
            against: '',
            failures: [],
            text: expect.stringContaining("$saw('g1')"),
        });
        await expect(preview(SONG_PATCH, 3, '')).rejects.toThrow();
    });
});

describe('the song wiring of MIDI', () => {
    const event: SongMidiEvent = {
        bar: 2,
        channel: 1,
        device: 'Pads',
        kind: 'press',
        number: 36,
        value: 100,
    };

    test('hands the engine’s events to the song the app plays, or the session’s', () => {
        let session: SongControls | null = null;
        const { synth } = wiring(null, () => session);
        const [[listener]] = synth.listenSongMidi.mock.calls as unknown as [
            [(event: SongMidiEvent) => void],
        ];
        listener(event);
        expect(fake.midi).toHaveBeenCalledWith(event);
        const midi = vi.fn();
        session = { midi } as unknown as SongControls;
        listener(event);
        expect(midi).toHaveBeenCalledWith(event);
        expect(fake.midi).toHaveBeenCalledTimes(1);
    });

    test('listens to the bindings of each state the song publishes', () => {
        const { synth } = wiring();
        const midi = [{ kind: 'note' as const, number: 36 }];
        fake.host.publish({ ...STOPPED_SONG, midi, status: 'playing' });
        fake.host.publish(STOPPED_SONG);
        expect(synth.setSongMidiBindings.mock.calls).toEqual([[midi], [[]]]);
    });

    test("a guest listens to the bindings the host's song shares until it leaves the session", () => {
        let session: SongControls | null = null;
        const { songs, synth } = wiring(null, () => session);
        const midi = [{ device: 'pads', kind: 'note' as const, number: 36 }];
        session = {
            state: () => ({ ...STOPPED_SONG, midi, status: 'playing' }),
        } as unknown as SongControls;
        songs.sessionChanged({ status: 'connected' } as SessionSnapshot);
        expect(synth.setSongMidiBindings).toHaveBeenLastCalledWith(midi);
        fake.host.publish({ ...STOPPED_SONG, midi: [] });
        expect(synth.setSongMidiBindings).toHaveBeenCalledTimes(1);
        session = null;
        songs.sessionChanged({ status: 'disconnected' } as SessionSnapshot);
        expect(synth.setSongMidiBindings).toHaveBeenLastCalledWith([]);
    });
});
