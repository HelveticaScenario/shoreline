import { describe, expect, test, vi } from 'vitest';
import type {
    DslExecuteRequest,
    DSLExecuteResult,
} from '../../../shared/ipcTypes';
import { STOPPED_SONG } from '../../../shared/song/songTypes';
import type { SongPlayerHost } from '../songActive';

const fake = vi.hoisted(() => ({
    host: null as unknown as SongPlayerHost,
    patchPath: null as string | null,
    landed: vi.fn(),
    stopNow: vi.fn(),
    moved: vi.fn(),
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

function wiring(lsp: FakeLsp | null = null) {
    fake.patchPath = SONG_PATCH;
    fake.landed.mockClear();
    fake.stopNow.mockClear();
    const latestRun = vi.fn((sourceId: string | null) =>
        sourceId === 'tab-1' ? { snapshots: new Map(), source: 'x' } : null,
    );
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
        session: () => null,
        shownHistory: () =>
            ({ source: vi.fn(), view: vi.fn(async () => null) }) as never,
        synth: { getTransportState: vi.fn() as never },
        validate: vi.fn(),
    });
    return { songs };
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
