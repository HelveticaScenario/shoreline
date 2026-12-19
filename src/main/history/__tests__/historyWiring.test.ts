import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionSnapshot } from '../../../shared/sessionTypes';
import { AuditionReturns } from '../../audition/auditionReturns';
import {
    ledgerWithEngine,
    snapshotsOf,
    submit,
} from '../../__tests__/updateLedgerFixture';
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
    const { engine, ledger } = ledgerWithEngine();
    const returns = new AuditionReturns(ledger);
    const wiring = createHistoryWiring({
        ledger,
        returns,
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
    return { become, engine, ledger, notifyWindow, returns, session, wiring };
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

    it('credits a live control commit to the peer whose edit the host relayed, else to itself', () => {
        const slider = {
            bufferPath: 'song.sl',
            group: ['g'],
            kind: 'slider' as const,
            label: 'cut',
            value: 1,
        };
        const { become, wiring } = setup(inSession('host'));
        const edits = vi.spyOn(wiring.recorder, 'controlEdit');
        wiring.bridge.onControlApply(slider, 'gus');
        wiring.commitLiveControl(slider, {});
        wiring.commitLiveControl(slider, {});
        become(SOLO);
        wiring.commitLiveControl(slider, {});
        expect(edits.mock.calls.map(([edit]) => edit.senderId)).toEqual([
            'gus',
            'me',
            undefined,
        ]);
    });

    it('commits a control into what plays and the return point, never into an audition, queued or playing', () => {
        const { engine, ledger, returns, wiring } = setup(SOLO);
        const slider = (value: number) =>
            `const cut = $slider('cut', ${value}, 100, 2000)`;
        const cut = (value: number) => ({
            bufferPath: 'song.sl',
            group: ['cut'],
            kind: 'slider' as const,
            label: 'cut',
            value,
        });
        const buffer = snapshotsOf({ 'const:cut': slider(500), bass: 'b1' });
        const node = snapshotsOf({ 'const:cut': slider(500), bass: 'n1' });
        submit(ledger, 1, buffer, 'all');
        engine.settle(1, 'applied');
        returns.noteSubmitted(
            2,
            { audition: { label: 'intro', nodeId: 'n' } },
            { snapshots: node, source: 'node', sourceId: 'song' },
        );
        submit(ledger, 2, node, 'all');

        wiring.commitLiveControl(cut(700), {});
        expect(ledger.played()!.source).toContain(slider(700));
        expect(returns.returnPoint()!.point!.source).toContain(slider(700));
        expect(
            ledger.latestSubmitted('song').get('const:cut')!.sourceText,
        ).toBe(slider(500));

        const nodeCut = () =>
            ledger.played()!.snapshots.get('const:cut')!.sourceText;
        engine.settle(2, 'applied');
        expect(nodeCut()).toBe(slider(500));
        wiring.commitLiveControl(cut(900), {});
        expect(ledger.played()!.snapshots.get('bass')!.sourceText).toBe('n1');
        expect(nodeCut()).toBe(slider(500));
        expect(returns.returnPoint()!.point!.source).toContain(slider(900));
    });
});
