import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionSnapshot } from '../../../shared/sessionTypes';
import {
    playedRunsWithEngine,
    sliderText,
} from '../../__tests__/playedRunsFixture';
import { parseLines } from '../historyRecords';
import { createHistoryWiring } from '../historyWiring';

let root: string;
beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'history-wiring-'));
});
afterEach(() => {
    fs.rmSync(root, { force: true, recursive: true });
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

function setup(snapshot: SessionSnapshot) {
    let current = snapshot;
    const session = {
        getSnapshot: () => current,
        notifyHistoryChanged: vi.fn(),
        sendHostRpc: vi.fn(async () => null),
    };
    const notifyWindow = vi.fn();
    const engine = playedRunsWithEngine();
    const wiring = createHistoryWiring({
        playedRuns: engine.playedRuns,
        notifyWindow,
        schemas: () => undefined,
        session: () => session,
        sessionFilePath: (rel) => path.join(root, rel),
        sessionRelPath: (file) => path.relative(root, file),
        transport: () => ({ bar: 1, bpm: 120 }),
    });
    wiring.setWorkspaceRoot(root);
    wiring.sessionChanged(snapshot);
    const become = (next: SessionSnapshot) => {
        current = next;
        wiring.sessionChanged(next);
    };
    let updateId = 0;
    /** Lands a run of `source` from the buffer of `file`, sent by `senderId`. */
    const play = async (file: string, source: string, senderId?: string) => {
        updateId += 1;
        wiring.noteSubmitted(updateId, {
            filePath: path.isAbsolute(file) ? file : undefined,
            senderId,
            sourceId: file,
        });
        engine.recordSource(file, source, updateId);
        engine.land(updateId);
        engine.playedRuns.played();
        await wiring.flush();
    };
    return { become, engine, notifyWindow, play, session, wiring };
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

    it('forgets an untitled buffer whose model closes, and no file’s', () => {
        const { wiring } = setup(SOLO);
        const closed = vi.spyOn(wiring.recorder, 'noteUntitledClosed');
        wiring.noteModelClosed('file:///ws/untitled-1.mts');
        wiring.noteModelClosed('file:///untitled-2.mts');
        expect(closed.mock.calls).toEqual([['untitled-2']]);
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
