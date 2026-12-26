import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
    HISTORY_CHANNELS,
    HistoryIPCHandlers,
} from '../../../shared/historyIpc';
import type { SessionSnapshot } from '../../../shared/sessionTypes';
import {
    playedRunsWithEngine,
    sliderText,
} from '../../__tests__/playedRunsFixture';
import { parseLines } from '../historyRecords';
import { createHistoryWiring } from '../historyWiring';

let root: string;
let untitledDir: string;
beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'history-wiring-'));
    untitledDir = fs.mkdtempSync(path.join(os.tmpdir(), 'history-untitled-'));
});
afterEach(() => {
    fs.rmSync(root, { force: true, recursive: true });
    fs.rmSync(untitledDir, { force: true, recursive: true });
});

const SOLO = {
    peers: [],
    role: null,
    selfId: null,
    selfName: 'Me',
    status: 'disconnected',
    workspaceRoot: null,
} as unknown as SessionSnapshot;

const inSession = (role: 'host' | 'guest'): SessionSnapshot => ({
    ...SOLO,
    peers: [{ id: 'gus', name: 'Gus' } as SessionSnapshot['peers'][number]],
    role,
    selfId: 'me',
    status: 'connected',
    workspaceRoot: root,
});

const recordsIn = (workspace: string) => {
    const dir = path.join(workspace, '.shoreline', 'history');
    return fs
        .readdirSync(dir)
        .flatMap((name) =>
            parseLines(fs.readFileSync(path.join(dir, name), 'utf8')),
        );
};

type Handlers = {
    [
        C in keyof typeof HISTORY_CHANNELS
    ]: HistoryIPCHandlers[(typeof HISTORY_CHANNELS)[C]];
};

function setup(snapshot: SessionSnapshot) {
    let current = snapshot;
    const session = {
        getSnapshot: () => current,
        notifyHistoryChanged: vi.fn(),
        sendHostRpc: vi.fn(async () => null),
    };
    const notifyWindow = vi.fn();
    const flushWindowStorage = vi.fn();
    const engine = playedRunsWithEngine();
    const wiring = createHistoryWiring({
        flushWindowStorage,
        playedRuns: engine.playedRuns,
        notifyWindow,
        schemas: () => undefined,
        session: () => session,
        sessionFilePath: (rel) => path.join(root, rel),
        sessionRelPath: (file) => path.relative(root, file),
        transport: () => ({ bar: 1, bpm: 120 }),
        untitledDir,
    });
    wiring.setWorkspaceRoot(root);
    wiring.sessionChanged(snapshot);
    const become = (next: SessionSnapshot) => {
        current = next;
        wiring.sessionChanged(next);
    };
    const handlers = {} as Handlers;
    wiring.registerIpc((channel, handler) => {
        Object.assign(handlers, { [channel]: handler });
    });
    let updateId = 0;
    /** Lands a run of `source` from the buffer of `file`, sent by `senderId`. */
    const play = async (file: string, source: string, senderId?: string) => {
        updateId += 1;
        wiring.noteSubmitted(updateId, {
            filePath: path.isAbsolute(file) ? file : undefined,
            senderId,
            sourceId: file,
        });
        engine.record(file, source, updateId);
        engine.land(updateId);
        engine.playedRuns.check();
        await wiring.flush();
    };
    return {
        become,
        engine,
        flushWindowStorage,
        handlers,
        notifyWindow,
        play,
        session,
        wiring,
    };
}

describe('history wiring', () => {
    it('notes runs except on a session guest, whose runs the host records', () => {
        const { become, wiring } = setup(SOLO);
        const noted = vi.spyOn(wiring.recorder, 'noteSubmitted');
        wiring.noteSubmitted(1, { sourceId: 'a' });
        become(inSession('guest'));
        wiring.noteSubmitted(2, { sourceId: 'a' });
        become(inSession('host'));
        wiring.noteSubmitted(3, { sourceId: 'a' });
        expect(noted.mock.calls.map(([id]) => id)).toEqual([1, 3]);
    });

    it('records while a join waits and again after leaving, but not as a guest', async () => {
        const file = path.join(root, 'song.sl');
        fs.writeFileSync(file, 'start');
        const { become, play } = setup(SOLO);
        become({ ...inSession('guest'), status: 'connecting' });
        await play(file, 'waiting');
        become(inSession('guest'));
        await play(file, 'joined');
        become(SOLO);
        await play(file, 'left');
        expect(
            recordsIn(root).flatMap((r) => (r.t === 'u' ? r.src : [])),
        ).toEqual(['waiting', 'left']);
    });

    it('credits each change in a session to the player who made it', async () => {
        const file = path.join(root, 'song.sl');
        fs.writeFileSync(file, 'start');
        const { become, engine, play, wiring } = setup(SOLO);
        const move = (value: number, senderId?: string) => {
            const intent = {
                bufferPath: 'song.sl',
                group: ['cut'],
                kind: 'slider' as const,
                label: 'cut',
                value,
            };
            if (senderId) {
                wiring.bridge.onControlApply(intent, senderId);
            }
            wiring.commitLiveControl(intent, () =>
                engine.moveSlider('cut', value),
            );
            return wiring.flush();
        };
        const patch = sliderText('cut', 0);
        await play(file, patch);
        become(inSession('host'));
        await play(file, `${patch}\n// me`, 'me');
        await play(file, `${patch}\n// gus`, 'gus');
        await move(1);
        await move(2, 'gus');
        await move(3, 'me');
        become(SOLO);
        await move(4);
        expect(
            recordsIn(root).flatMap((r) => (r.t === 'u' ? [r.by] : [])),
        ).toEqual([undefined, 'Me', 'Gus', 'Me', 'Gus', 'Me', undefined]);
    });

    it('keeps an untitled buffer’s history for the panel, and tells guests of it', async () => {
        const { notifyWindow, play, session } = setup(inSession('host'));
        await play('untitled-1', 'bass: $saw("c2")', 'gus');
        expect(notifyWindow).toHaveBeenCalledWith('untitled-1');
        expect(session.notifyHistoryChanged).toHaveBeenCalledWith('untitled:1');
        expect(fs.existsSync(path.join(root, '.shoreline'))).toBe(false);
    });

    it('forgets an untitled buffer as it closes, and keeps the ones a session sets aside', async () => {
        const { become, handlers, play } = setup(SOLO);
        const history = () => handlers.HISTORY_GET('untitled-1');
        await play('untitled-1', 'bass: $saw("c2")');
        become(inSession('guest'));
        handlers.HISTORY_UNTITLED_CLOSED('untitled-1');
        become(SOLO);
        expect((await history())?.rows).toHaveLength(1);
        handlers.HISTORY_UNTITLED_CLOSED('untitled-1');
        expect(await history()).toBeNull();
        expect(recordsIn(untitledDir)).toEqual([]);
    });

    it('goes on, once the app starts again, from the unsaved code that came back', async () => {
        const file = path.join(root, 'song.sl');
        fs.writeFileSync(file, 'A');
        const before = setup(SOLO);
        await before.play(file, 'A');
        await before.play(file, 'B');
        fs.writeFileSync(file, 'B');
        const idOf = async (app: ReturnType<typeof setup>, row: number) =>
            (await app.handlers.HISTORY_GET(file))!.rows[row].id;
        await before.handlers.HISTORY_RESTORE(file, await idOf(before, 0));
        await before.play(file, 'C');
        await before.play('untitled-1', 'U');
        await before.play('untitled-2', 'V');

        const after = setup(SOLO);
        after.handlers.HISTORY_BUFFERS_REOPENED([
            { patch: file, text: 'C' },
            { patch: 'untitled-2', text: 'V' },
        ]);
        expect(await after.handlers.HISTORY_STAR(file, 'C')).toEqual({
            star: 'set',
            unplayed: false,
        });
        await after.play(file, 'D');
        const { rows } = (await after.handlers.HISTORY_GET(file))!;
        expect(rows[2]).toMatchObject({ prev: rows[0].id, starred: true });
        expect(rows[3].prev).toBe(rows[2].id);
        expect(await after.handlers.HISTORY_GET('untitled-1')).toBeNull();
        expect(
            (await after.handlers.HISTORY_GET('untitled-2'))!.rows,
        ).toHaveLength(1);
    });

    it('keeps, as a guest’s window opens again, only the set-aside buffers that came back', async () => {
        const { become, handlers, play } = setup(SOLO);
        await play('untitled-1', 'U');
        await play('untitled-2', 'V');
        become(inSession('guest'));
        handlers.HISTORY_BUFFERS_REOPENED([{ patch: 'untitled-2', text: 'V' }]);
        become(SOLO);
        expect(await handlers.HISTORY_GET('untitled-1')).toBeNull();
        expect((await handlers.HISTORY_GET('untitled-2'))!.rows).toHaveLength(
            1,
        );
    });

    it('keeps, as a host’s window opens again, the untitled buffers the session shares', async () => {
        const host = {
            ...inSession('host'),
            openEditors: ['song.sl', 'untitled:1'],
        };
        const { handlers, play } = setup(host);
        await play('untitled-1', 'U');
        await play('untitled-2', 'V');
        handlers.HISTORY_BUFFERS_REOPENED([]);
        expect((await handlers.HISTORY_GET('untitled-1'))!.rows).toHaveLength(
            1,
        );
        expect(await handlers.HISTORY_GET('untitled-2')).toBeNull();
    });

    it('has the window’s buffers on disk as an untitled one gains a history', async () => {
        const file = path.join(root, 'song.sl');
        fs.writeFileSync(file, 'A');
        const { flushWindowStorage, play } = setup(SOLO);
        await play(file, 'A');
        expect(flushWindowStorage).not.toHaveBeenCalled();
        await play('untitled-1', 'U');
        expect(flushWindowStorage).toHaveBeenCalled();
    });

    it('still shows what plays in an untitled buffer once a folder opens', async () => {
        const { handlers, play, wiring } = setup(SOLO);
        const sounding = async (patch: string) =>
            (await handlers.HISTORY_GET(patch))!.sounding;
        const file = path.join(root, 'song.sl');
        fs.writeFileSync(file, 'A');
        await play('untitled-1', 'U');
        const elsewhere = path.join(root, 'elsewhere');
        fs.mkdirSync(elsewhere);
        wiring.setWorkspaceRoot(elsewhere);
        expect(await sounding('untitled-1')).not.toBeNull();

        wiring.setWorkspaceRoot(root);
        await play(file, 'A');
        wiring.setWorkspaceRoot(elsewhere);
        wiring.setWorkspaceRoot(root);
        expect(await sounding(file)).toBeNull();
    });

    it('tells the window and, on a host, every guest when a history changes', async () => {
        const file = path.join(root, 'song.sl');
        fs.writeFileSync(file, 'bass: $saw("c2")');
        const { notifyWindow, play, session } = setup(inSession('host'));
        await play(file, 'bass: $saw("c3")');
        expect(notifyWindow).toHaveBeenCalledWith(file);
        expect(session.notifyHistoryChanged).toHaveBeenCalledWith('song.sl');
    });

    it('tells a guest’s window when the host’s history of a file changes', () => {
        const { notifyWindow, wiring } = setup(inSession('guest'));
        wiring.bridge.onHistoryChanged('songs/a.sl');
        expect(notifyWindow).toHaveBeenCalledWith(
            path.join(root, 'songs/a.sl'),
        );
    });
});
