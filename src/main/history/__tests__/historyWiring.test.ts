import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionSnapshot } from '../../../shared/sessionTypes';
import { playedRunsWithEngine } from '../../__tests__/playedRunsFixture';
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

function setup(snapshot: SessionSnapshot) {
    let current = snapshot;
    const session = {
        getSnapshot: () => current,
        notifyHistoryChanged: vi.fn(),
        sendHostRpc: vi.fn(async () => null),
    };
    const notifyWindow = vi.fn();
    const wiring = createHistoryWiring({
        playedRuns: playedRunsWithEngine().playedRuns,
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
    return { become, notifyWindow, session, wiring };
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
        const { become, wiring } = setup(SOLO);
        const save = (text: string) => {
            wiring.recorder.noteSave(file, text);
            return wiring.flush();
        };
        become({ ...inSession('guest'), status: 'connecting' });
        const noted = vi.spyOn(wiring.recorder, 'noteSubmitted');
        wiring.noteSubmitted(1, { sourceId: 'a' });
        expect(noted).toHaveBeenCalled();
        await save('waiting');
        become(inSession('guest'));
        await save('joined');
        become(SOLO);
        await save('left');

        const dir = path.join(root, '.shoreline', 'history');
        const saved = fs
            .readdirSync(dir)
            .flatMap((name) =>
                parseLines(fs.readFileSync(path.join(dir, name), 'utf8')),
            )
            .flatMap((r) => (r.t === 's' ? r.src : []));
        expect(saved).toEqual(['waiting', 'left']);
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
        const { notifyWindow, session, wiring } = setup(inSession('host'));
        wiring.recorder.noteSave(file, 'bass: $saw("c3")');
        await wiring.flush();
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
