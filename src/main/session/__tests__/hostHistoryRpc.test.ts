import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HistoryView } from '../../../shared/historyTypes';
import type { SessionSnapshot } from '../../../shared/sessionTypes';
import { playedRunsWithEngine } from '../../__tests__/playedRunsFixture';
import { localHistory } from '../../history/historyAccess';
import { foldHistory } from '../../history/historyFold';
import { registerHistoryIpc } from '../../history/historyIpc';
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
    const { land, playedRuns, recordSource } = playedRunsWithEngine();
    let snapshot = (): SessionSnapshot => {
        throw new Error('no session yet');
    };
    const recorder = new HistoryRecorder({
        peerName: (peerId) => peerNameIn(snapshot(), peerId),
        playedRuns,
        transport: () => ({ bar: 4, bpm: 128 }),
    });
    recorder.setStore(new HistoryStore(root));
    const local = localHistory(recorder);
    const hooks = hostHistoryHooks(recorder, local, () => snapshot());
    const host = new HostSession(
        makeBridge({
            getHostWorkspaceRoot: () => root,
            history: hooks.history,
            onFileSaved: hooks.onFileSaved,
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
    registerHostRpcResponders(host, GUEST, {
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
    } as unknown as ConnectedGuest);
    const sendRpc = async (method: string, params: unknown) =>
        overWire(await responders.get(method)!(overWire(params)));
    const guestRoot = path.join(os.tmpdir(), 'guest-mirror');
    const guestReader = guestHistoryClient(sendRpc, (filePath) =>
        path.relative(guestRoot, filePath).split(path.sep).join('/'),
    );
    return {
        guestFile: (rel: string) => path.join(guestRoot, rel),
        guestReader,
        host,
        land,
        local,
        playedRuns,
        recordSource,
        recorder,
        responders,
        sendRpc,
    };
}

describe('host history over a session', () => {
    it('records a guest’s run and saves under the guest’s name', async () => {
        const {
            host,
            land,
            local,
            playedRuns,
            recordSource,
            recorder,
            sendRpc,
        } = setup();
        const file = path.join(root, 'song.sl');
        const sim = createSessionSim({
            guestPeerIds: [GUEST],
            hostPeerId: 'host',
            initialSource: SOURCE,
        });
        sim.editAt(GUEST, SOURCE.indexOf('c2'), 2, 'e2');
        const command = await sim.run(GUEST);
        sim.dispose();
        expect(command.senderId).toBe(GUEST);

        recorder.noteSubmitted(1, {
            filePath: file,
            senderId: command.senderId,
            sourceId: 'song',
        });
        recordSource('song', command.source, 1);
        land(1);
        playedRuns.played();
        await sendRpc('writeFile', {
            content: command.source,
            path: 'song.sl',
        });
        await host.writeFileContent('song.sl', `${command.source}\n`);
        await recorder.flush();

        const { rows } = (await local.view(file))!;
        const update = rows.find((r) => r.kind === 'update' && r.by);
        expect(update).toMatchObject({ bar: 4, bpm: 128, by: 'Gus' });
        expect(
            rows
                .filter((r) => r.kind === 'save')
                .sort((a, b) => a.by!.localeCompare(b.by!))
                .map((r) => [r.by, r.update]),
        ).toEqual([
            ['Gus', update!.id],
            ['Hana', undefined],
        ]);
    });

    it('credits a guest’s save of an untitled buffer and follows a guest’s rename', async () => {
        const { local, recorder, sendRpc } = setup();
        const { path: untitled } = (await sendRpc('createUntitled', {
            content: '',
        })) as { path: string };
        await sendRpc('promoteUntitled', {
            content: 'pad: $tri("e3")',
            filePath: 'pad.sl',
            untitledPath: untitled,
        });
        await sendRpc('renamePath', { newPath: 'pads.sl', oldPath: 'pad.sl' });
        await recorder.flush();

        const dir = path.join(root, '.shoreline', 'history');
        const files = fs.readdirSync(dir);
        expect(files).toHaveLength(1);
        const records = parseLines(
            fs.readFileSync(path.join(dir, files[0]), 'utf8'),
        );
        expect(foldHistory(records).path).toBe('pads.sl');
        const view = (await local.view(path.join(root, 'pads.sl')))!;
        expect(view.rows.find((r) => r.kind === 'save')?.by).toBe('Gus');
    });

    it('lets a guest read views and sources, and nothing more', async () => {
        const { guestFile, guestReader, local, recorder, responders } = setup();
        recorder.noteSave(path.join(root, 'song.sl'), 'bass: $saw(');
        await recorder.flush();
        const hostView = (await local.view(path.join(root, 'song.sl')))!;

        const view = (await guestReader.view(
            guestFile('song.sl'),
        )) as HistoryView;
        expect(view).toEqual(hostView);
        const save = view.rows.find((r) => r.kind === 'save')!;
        expect(await guestReader.source(guestFile('song.sl'), save.id)).toBe(
            'bass: $saw(',
        );
        expect(
            await guestReader.source(guestFile('song.sl'), 'nope'),
        ).toBeNull();
        await expect(
            guestReader.view(guestFile('.shoreline/x.sl')),
        ).rejects.toThrow('Unsafe session path');
        expect(
            [...responders.keys()].filter((m) => m.startsWith('history')),
        ).toEqual(['historyGet', 'historySource']);

        const handlers = new Map<string, (...args: unknown[]) => unknown>();
        registerHistoryIpc(
            (channel, handler) =>
                handlers.set(
                    channel,
                    handler as (...args: unknown[]) => unknown,
                ),
            local,
            () => guestReader,
        );
        expect(
            await handlers.get('HISTORY_GET')!(guestFile('song.sl')),
        ).toEqual(hostView);
        await expect(
            handlers.get('HISTORY_TAG')!(guestFile('song.sl'), {
                kind: 'star',
                node: save.id,
                op: 'set',
            }),
        ).rejects.toThrow('Only the session host');
        await expect(
            handlers.get('HISTORY_RESTORE')!(
                guestFile('song.sl'),
                save.id,
                SOURCE,
            ),
        ).rejects.toThrow('Only the session host');
    });

    it('serves no file a link leads out of the workspace to', async () => {
        const { recorder, sendRpc } = setup();
        const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'outside-'));
        try {
            fs.writeFileSync(path.join(outside, 's.sl'), SOURCE);
            fs.symlinkSync(outside, path.join(root, 'linked'), 'dir');
            const local = await localHistory(recorder).view(
                path.join(root, 'linked', 's.sl'),
            );
            expect(local).not.toBeNull();
            expect(
                await sendRpc('historyGet', { path: 'linked/s.sl' }),
            ).toEqual(await sendRpc('historyGet', { path: 'none.sl' }));
        } finally {
            fs.rmSync(outside, { force: true, recursive: true });
        }
    });

    it('records an untitled buffer the session saves into its file', async () => {
        const { host, land, local, recorder, recordSource } = setup();
        recorder.noteSubmitted(1, { sourceId: 'untitled-1' });
        recordSource('untitled-1', 'pad: $sine("c4")', 1);
        land(1);
        await host.promoteUntitled('untitled:1', 'new.sl', SOURCE);
        await recorder.flush();
        const view = (await local.view(path.join(root, 'new.sl')))!;
        expect(
            await local.source(path.join(root, 'new.sl'), view.sounding!),
        ).toContain('pad: $sine("c4")');
    });

    it('records nothing for a guest’s own bridge', () => {
        const recorder = {
            notePathMoved: vi.fn(),
            noteSave: vi.fn(),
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
        hooks.onFileSaved('song.sl', SOURCE, GUEST);
        hooks.onPathRenamed({ newPath: 'b.sl', oldPath: 'song.sl' });
        expect(recorder.noteSave).not.toHaveBeenCalled();
        expect(recorder.notePathMoved).not.toHaveBeenCalled();
    });
});
