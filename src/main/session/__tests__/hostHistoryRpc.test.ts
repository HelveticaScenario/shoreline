import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toUntitledSessionPath } from '../../../shared/sessionPaths';
import type {
    SessionPlaybackRunResult,
    SessionSnapshot,
} from '../../../shared/sessionTypes';
import { playedRunsWithEngine } from '../../__tests__/playedRunsFixture';
import { historiesOf } from '../../history/__tests__/historiesFixture';
import { localHistory } from '../../history/historyAccess';
import { HistoryRecorder } from '../../history/historyRecorder';
import { parseLines } from '../../history/historyRecords';
import { HistoryStore } from '../../history/historyStore';
import { hostHistoryHooks, peerNameIn } from '../../history/sessionHistory';
import { guestHistoryClient } from '../guestHistoryClient';
import type { ConnectedGuest } from '../hostPeers';
import { registerHostRpcResponders } from '../hostRpc';
import { HostSession } from '../hostSession';
import { makeBridge } from './sessionPeerDocs';
import { createSessionSim } from './sessionSim';

const GUEST = 'guest-1';
const SOURCE = 'bass: $saw("c2")';

let root: string;
beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'host-history-rpc-'));
    fs.writeFileSync(path.join(root, 'song.sl'), SOURCE);
});
afterEach(() => {
    fs.rmSync(root, { force: true, recursive: true });
});

type Responder = (params: unknown) => unknown;

/** Sends `value` the way the session wire does, as JSON. */
const overWire = (value: unknown) =>
    value === undefined ? undefined : JSON.parse(JSON.stringify(value));

/**
 * A host session with no swarm, its history recorder, and a guest whose RPCs
 * reach the host's responders directly.
 */
function setup() {
    const { land, playedRuns, record } = playedRunsWithEngine();
    let snapshot = (): SessionSnapshot => {
        throw new Error('no session yet');
    };
    const recorder = new HistoryRecorder({
        peerName: (id) => peerNameIn(snapshot(), id),
        playedRuns,
        transport: () => ({ bar: 4, bpm: 128 }),
    });
    recorder.setStore(historiesOf(new HistoryStore(root)));
    const local = localHistory(recorder);
    const hooks = hostHistoryHooks(recorder, local, () => snapshot());
    const host = new HostSession(
        makeBridge({
            getHostWorkspaceRoot: () => root,
            history: hooks.history,
            onPathRenamed: hooks.onPathRenamed,
        }),
        () => {
            throw new Error('no swarm in this test');
        },
        root,
        { displayName: 'Hana' },
    );
    snapshot = () => {
        const state = host.getSnapshot();
        return {
            ...state,
            peers: [
                ...state.peers,
                { color: '', id: GUEST, name: 'Gus', role: 'guest' },
            ],
        };
    };
    const responders = new Map<string, Responder>();
    const guest = {
        activeAssetStreams: new Map(),
        channels: {
            rpc: {
                respond: (method: string, responder: Responder) =>
                    responders.set(method, responder),
            },
            sendControl: () => {},
            sendYjs: () => {},
        },
        openFiles: new Set(),
        peer: { color: '', id: GUEST, name: 'Gus', role: 'guest' },
    } as unknown as ConnectedGuest;
    registerHostRpcResponders(host, GUEST, guest);
    const sendRpc = async (method: string, params: unknown) =>
        overWire(await responders.get(method)!(overWire(params)));
    const guestRoot = path.join(os.tmpdir(), 'guest-mirror');
    const guestMarker = guestHistoryClient(
        sendRpc,
        (filePath) =>
            toUntitledSessionPath(filePath) ??
            path.relative(guestRoot, filePath).split(path.sep).join('/'),
    );
    let updateId = 0;
    /** Lands a run of `source` from the host's buffer `sourceId`. */
    const play = async (
        sourceId: string,
        source: string,
        senderId = 'host',
    ) => {
        updateId += 1;
        recorder.noteSubmitted(updateId, {
            filePath: sourceId.startsWith('untitled-')
                ? undefined
                : path.join(root, sourceId),
            senderId,
            sourceId,
        });
        record(sourceId, source, updateId);
        land(updateId);
        playedRuns.check();
        await recorder.flush();
    };
    return {
        guest,
        guestFile: (rel: string) => path.join(guestRoot, rel),
        guestMarker,
        hooks,
        host,
        local,
        play,
        recorder,
        responders,
        sendRpc,
    };
}

describe('host history over a session', () => {
    it('records a guest’s run under the name they have then', async () => {
        const { local, play } = setup();
        const sim = createSessionSim({
            guestPeerIds: [GUEST],
            hostPeerId: 'host',
            initialSource: SOURCE,
        });
        sim.editAt(GUEST, SOURCE.indexOf('c2'), 2, 'e2');
        const command = await sim.run(GUEST);
        sim.dispose();

        await play('song.sl', command.source, command.senderId);
        const { rows } = (await local.view(path.join(root, 'song.sl')))!;
        expect(rows).toEqual([
            expect.objectContaining({ bar: 4, bpm: 128, by: 'Gus' }),
        ]);
    });

    it('follows a guest’s rename', async () => {
        const { local, play, recorder, sendRpc } = setup();
        await play('song.sl', SOURCE);
        await sendRpc('renamePath', { newPath: 'pads.sl', oldPath: 'song.sl' });
        await recorder.flush();
        const view = await local.view(path.join(root, 'pads.sl'));
        expect(view!.rows).toHaveLength(1);
    });

    it('lets a guest read and mark the host’s history under their name, and restore nothing', async () => {
        const { guest, guestFile, guestMarker, local, play, responders } =
            setup();
        await play('song.sl', SOURCE);
        const file = guestFile('song.sl');
        const hostView = async () =>
            (await local.view(path.join(root, 'song.sl')))!;

        expect(await guestMarker.view(file)).toEqual(await hostView());
        const [{ id }] = (await hostView()).rows;
        expect(await guestMarker.source(file, id)).toBe(SOURCE);
        expect(await guestMarker.source(file, 'nope')).toBeNull();
        await expect(
            guestMarker.view(guestFile('.shoreline/x.sl')),
        ).rejects.toThrow('Unsafe session path');

        expect(await guestMarker.star(file, 'newer')).toEqual({
            star: 'set',
            unplayed: true,
        });
        guest.peer = { ...guest.peer, name: 'Gustav' };
        await guestMarker.tag(file, {
            kind: 'label',
            name: 'drop',
            node: id,
            op: 'set',
        });
        expect((await hostView()).rows).toEqual([
            expect.objectContaining({ labels: ['drop'], starred: true }),
        ]);
        await guestMarker.tag(file, { kind: 'star', node: id, op: 'del' });
        expect((await hostView()).rows[0].starred).toBe(false);
        const [name] = fs.readdirSync(path.join(root, '.shoreline', 'history'));
        const tags = parseLines(
            fs.readFileSync(
                path.join(root, '.shoreline', 'history', name),
                'utf8',
            ),
        ).flatMap((r) => (r.t === 'tag' ? [[r.kind, r.op, r.by]] : []));
        expect(tags).toEqual([
            ['star', 'set', 'Gus'],
            ['label', 'set', 'Gustav'],
            ['star', 'del', 'Gustav'],
        ]);
        expect(
            [...responders.keys()].filter((m) => m.startsWith('history')),
        ).toEqual(['historyGet', 'historySource', 'historyTag', 'historyStar']);
    });

    it('serves and marks no file a link leads out of the workspace to', async () => {
        const { local, play, sendRpc } = setup();
        const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'outside-'));
        try {
            fs.writeFileSync(path.join(outside, 's.sl'), SOURCE);
            fs.symlinkSync(outside, path.join(root, 'linked'), 'dir');
            await play('linked/s.sl', SOURCE);
            const seen = async () =>
                (await local.view(path.join(root, 'linked', 's.sl')))!;
            expect((await seen()).rows).toHaveLength(1);
            expect(
                await sendRpc('historyGet', { path: 'linked/s.sl' }),
            ).toBeNull();
            expect(
                await sendRpc('historyStar', {
                    bufferText: SOURCE,
                    path: 'linked/s.sl',
                }),
            ).toEqual({ star: 'none', unplayed: false });
            expect((await seen()).rows[0].starred).toBe(false);
        } finally {
            fs.rmSync(outside, { force: true, recursive: true });
        }
    });

    it('serves an untitled buffer’s history, which goes on in the file it is saved as', async () => {
        const { guestMarker, host, local, play, recorder } = setup();
        await play('untitled-1', SOURCE);
        await guestMarker.star('untitled-1', SOURCE);
        const view = (await guestMarker.view('untitled-1'))!;
        expect(view.rows).toEqual([expect.objectContaining({ starred: true })]);

        await host.promoteUntitled('untitled:1', 'new.sl', SOURCE);
        await recorder.flush();
        expect(await guestMarker.view('untitled-1')).toBeNull();
        expect(await local.view(path.join(root, 'new.sl'))).toEqual(view);
    });

    it('stars a run its guests are still preparing', async () => {
        const { guestFile, guestMarker, hooks, play } = setup();
        const file = guestFile('song.sl');
        await play('song.sl', SOURCE);
        let prepared = (_: SessionPlaybackRunResult) => {};
        hooks.onRunStarting(
            'song.sl',
            new Promise((resolve) => {
                prepared = resolve;
            }),
        );
        const next = 'bass: $saw("c3")';
        const starring = guestMarker.star(file, next);
        prepared({ kind: 'run' } as SessionPlaybackRunResult);
        await new Promise((resolve) => {
            setImmediate(resolve);
        });
        await play('song.sl', next);
        await starring;
        const { rows } = (await guestMarker.view(file))!;
        const starred = rows.filter((row) => row.starred);
        expect(rows).toHaveLength(2);
        expect(starred).toHaveLength(1);
        expect(await guestMarker.source(file, starred[0].id)).toBe(next);
    });

    it('stars at once beside a run that settles without playing', async () => {
        const { guestFile, guestMarker, hooks, play, recorder } = setup();
        await play('song.sl', SOURCE);
        const wait = vi.spyOn(recorder, 'nextSubmission');
        for (const result of [
            { kind: 'cancelled' },
            { edits: [], isUnfinished: false, kind: 'needs' },
        ] satisfies SessionPlaybackRunResult[]) {
            hooks.onRunStarting('song.sl', Promise.resolve(result));
            expect(
                await guestMarker.star(guestFile('song.sl'), SOURCE),
            ).toEqual({ star: 'set', unplayed: false });
        }
        expect(wait).not.toHaveBeenCalled();
    });

    it('waits as long as the host does for a star, and not for a read', async () => {
        const send = vi.fn(async (method: string) =>
            method === 'historyStar' ? { star: 'none', unplayed: false } : null,
        );
        const marker = guestHistoryClient(send, () => 'song.sl');
        await marker.star('song.sl', '');
        await marker.view('song.sl');
        expect(send.mock.calls).toEqual([
            ['historyStar', { bufferText: '', path: 'song.sl' }, 0],
            ['historyGet', { path: 'song.sl' }],
        ]);
    });

    it('records nothing for a guest’s own bridge', () => {
        const recorder = {
            nextSubmission: vi.fn(),
            notePathMoved: vi.fn(),
            noteStarting: vi.fn(),
            noteUntitledSaved: vi.fn(),
        };
        const hooks = hostHistoryHooks(
            recorder,
            localHistory({} as never),
            () =>
                ({
                    peers: [],
                    role: 'guest',
                    selfId: GUEST,
                    selfName: 'Gus',
                    workspaceRoot: root,
                }) as unknown as SessionSnapshot,
        );
        hooks.onPathRenamed({ newPath: 'b.sl', oldPath: 'song.sl' });
        expect(recorder.notePathMoved).not.toHaveBeenCalled();
    });
});
