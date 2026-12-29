import { createHash, randomBytes } from 'node:crypto';
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { codeStyleFromPrettier, parseShoreline } from '@shoreline/lang';
import { resolvePrettierOptions } from '../../../shared/dsl/prettierOptions';
import type {
    SessionControlApplyEvent,
    SessionCursorEvent,
    SessionPathDeletedEvent,
    SessionPathRenamedEvent,
    SessionPlaybackCommand,
    SessionSnapshot,
    SessionYjsUpdateEvent,
} from '../../../shared/sessionTypes';
import { readWorkspaceTree } from '../../workspaceTree';
import { SessionManager } from '../sessionManager';
import { makeBridge } from './sessionPeerDocs';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const createTestnet = require('hyperdht/testnet') as (
    size?: number,
) => Promise<{
    bootstrap: Array<{ host: string; port: number }>;
    destroy: () => Promise<void>;
}>;

/** `guest` replaces all of `file` with `text`, once `host` has it. */
async function rewrite(
    guest: SessionManager,
    host: SessionManager,
    file: string,
    text: string,
): Promise<void> {
    await guest.openFile(file);
    const doc = new Y.Doc();
    Y.applyUpdate(doc, guest.getDocState(file)!);
    const before = Y.encodeStateVector(doc);
    const content = doc.getText('content');
    content.delete(0, content.length);
    content.insert(0, text);
    guest.applyLocalYjsUpdate(
        file,
        Y.encodeStateAsUpdate(doc, before),
        'typing',
    );
    await waitFor(() => host.getDocContent(file) === text);
}

const DEFAULT_STYLE = codeStyleFromPrettier(resolvePrettierOptions());
const VERSION_HEADER = '// @shoreline 1.0\n';

async function waitFor(
    predicate: () => boolean,
    timeoutMs = 10_000,
): Promise<void> {
    const start = Date.now();
    while (!predicate()) {
        if (Date.now() - start > timeoutMs) {
            throw new Error('Timed out waiting for condition');
        }
        await new Promise((r) => setTimeout(r, 25));
    }
}

/**
 * Counts the state emits from `from` on that change anything besides
 * `clockOffsetMs`, which a clock-sync pong may refresh at any moment.
 */
function countNonClockStates(states: SessionSnapshot[], from: number): number {
    let count = 0;
    for (let i = Math.max(from, 1); i < states.length; i++) {
        const { clockOffsetMs: prevOffset, ...prev } = states[i - 1];
        const { clockOffsetMs: nextOffset, ...next } = states[i];
        if (
            prevOffset === nextOffset ||
            JSON.stringify(prev) !== JSON.stringify(next)
        ) {
            count++;
        }
    }
    return count;
}

describe('SessionManager P2P integration (Hyperswarm testnet)', () => {
    const cleanups: Array<() => Promise<void>> = [];

    afterEach(async () => {
        delete process.env.MODULAR_SESSION_BOOTSTRAP;
        while (cleanups.length > 0) {
            await cleanups.pop()!().catch(() => {});
        }
    });

    it('syncs 3 peers, initial dirty buffers, version stamps, Yjs isolation, SHA-256 assets, playback tempo, rename/delete, and disk sync', async () => {
        const testnet = await createTestnet(3);
        cleanups.push(() => testnet.destroy());
        process.env.MODULAR_SESSION_BOOTSTRAP = testnet.bootstrap
            .map((b) => `${b.host}:${b.port}`)
            .join(',');

        const tmpRoot = await fsp.mkdtemp(
            path.join(os.tmpdir(), 'shoreline-session-test-'),
        );
        cleanups.push(() => fsp.rm(tmpRoot, { force: true, recursive: true }));

        const hostWorkspace = path.join(tmpRoot, 'host-ws');
        const hostCache = path.join(tmpRoot, 'host-cache');
        const guestACache = path.join(tmpRoot, 'guest-a-cache');
        const guestBCache = path.join(tmpRoot, 'guest-b-cache');
        await fsp.mkdir(path.join(hostWorkspace, 'wavs'), { recursive: true });

        const diskPatch = [
            '$setTempo(138)',
            '$setTimeSignature(3, 4)',
            "const cutoff = $slider('Cutoff', 1.0, 0, 5)",
            "const kick = $sampler('/wavs/kick.wav')",
            "bass: $saw('c2')",
        ].join('\n');
        const dirtyHostPatch = diskPatch.replace('1.0', '1.5');
        await fsp.writeFile(
            path.join(hostWorkspace, 'main.sl'),
            VERSION_HEADER + diskPatch,
            'utf8',
        );
        await fsp.writeFile(
            path.join(hostWorkspace, 'extra.sl'),
            "lead: $sine('c4')\n",
            'utf8',
        );
        const wavBytes = Buffer.from('RIFF-fake-wav-payload-1234567890');
        await fsp.writeFile(
            path.join(hostWorkspace, 'wavs', 'kick.wav'),
            wavBytes,
        );

        const makeRecorder = () => ({
            controlApplies: [] as SessionControlApplyEvent[],
            cursors: [] as SessionCursorEvent[],
            deleted: [] as SessionPathDeletedEvent[],
            playbacks: [] as SessionPlaybackCommand[],
            renamed: [] as SessionPathRenamedEvent[],
            /** The open tabs known when each rename arrived. */
            tabsAtRename: [] as string[][],
            saved: [] as string[],
            states: [] as SessionSnapshot[],
            yjsUpdates: [] as SessionYjsUpdateEvent[],
        });

        const hostEvents = makeRecorder();
        const guestAEvents = makeRecorder();
        const guestBEvents = makeRecorder();

        const host = new SessionManager({
            ...makeBridge(),
            cacheRoot: hostCache,
            getCodeStyle: () => DEFAULT_STYLE,
            getHostWorkspaceRoot: () => hostWorkspace,
            listWorkspaceTree: async (root) => readWorkspaceTree(root).entries,
            onClockConfig: () => {},
            onControlApply: (e) => hostEvents.controlApplies.push(e),
            onCursor: (c) => hostEvents.cursors.push(c),
            onFileSaved: (fp) => hostEvents.saved.push(fp),
            onPathDeleted: (e) => hostEvents.deleted.push(e),
            onPathRenamed: (e) => hostEvents.renamed.push(e),
            onPlaybackCommand: (cmd) => hostEvents.playbacks.push(cmd),
            onStateChange: (s) => hostEvents.states.push(s),
            onYjsUpdate: (e) => hostEvents.yjsUpdates.push(e),
            readFileForEditor: async (absPath) => {
                const raw = await fsp.readFile(absPath, 'utf8');
                return raw.startsWith(VERSION_HEADER)
                    ? raw.slice(VERSION_HEADER.length)
                    : raw;
            },
            writeFileFromEditor: async (absPath, content) => {
                const body = content.startsWith(VERSION_HEADER)
                    ? content
                    : VERSION_HEADER + content;
                await fsp.writeFile(absPath, body, 'utf8');
            },
        });
        const guestA = new SessionManager({
            ...makeBridge(),
            cacheRoot: guestACache,
            getCodeStyle: () => DEFAULT_STYLE,
            getHostWorkspaceRoot: () => null,
            listWorkspaceTree: async (root) => readWorkspaceTree(root).entries,
            onClockConfig: () => {},
            onControlApply: (e) => guestAEvents.controlApplies.push(e),
            onCursor: (c) => guestAEvents.cursors.push(c),
            onFileSaved: (fp) => guestAEvents.saved.push(fp),
            onPathDeleted: (e) => guestAEvents.deleted.push(e),
            onPathRenamed: (e) => guestAEvents.renamed.push(e),
            onPlaybackCommand: (cmd) => guestAEvents.playbacks.push(cmd),
            onStateChange: (s) => guestAEvents.states.push(s),
            onYjsUpdate: (e) => guestAEvents.yjsUpdates.push(e),
        });
        const guestB = new SessionManager({
            ...makeBridge(),
            cacheRoot: guestBCache,
            getCodeStyle: () => DEFAULT_STYLE,
            getHostWorkspaceRoot: () => null,
            listWorkspaceTree: async (root) => readWorkspaceTree(root).entries,
            onClockConfig: () => {},
            onControlApply: (e) => guestBEvents.controlApplies.push(e),
            onCursor: (c) => guestBEvents.cursors.push(c),
            onFileSaved: (fp) => guestBEvents.saved.push(fp),
            onPathDeleted: (e) => guestBEvents.deleted.push(e),
            onPathRenamed: (e) => {
                guestBEvents.renamed.push(e);
                guestBEvents.tabsAtRename.push(
                    guestBEvents.states.at(-1)?.openEditors ?? [],
                );
            },
            onPlaybackCommand: (cmd) => guestBEvents.playbacks.push(cmd),
            onStateChange: (s) => guestBEvents.states.push(s),
            onYjsUpdate: (e) => guestBEvents.yjsUpdates.push(e),
        });
        cleanups.push(() => guestB.leaveSession());
        cleanups.push(() => guestA.leaveSession());
        cleanups.push(() => host.leaveSession());

        // Host seeds dirty buffer before opening swarm.
        const hostSnap = await host.hostSession({
            displayName: 'Alice',
            initialBuffers: [
                {
                    content: dirtyHostPatch,
                    path: 'main.sl',
                    savedContent: diskPatch,
                },
            ],
            roomCode: 'reef-1234-test',
        });
        expect(hostSnap.status).toBe('connected');
        expect(hostSnap.role).toBe('host');

        // Start joining Guest A & Guest B — Host must explicitly admit each guest.
        const joinA = guestA.joinSession({
            displayName: 'Bob',
            roomCode: 'reef-1234-test',
        });
        const joinB = guestB.joinSession({
            displayName: 'Cara',
            roomCode: 'reef-1234-test',
        });

        await waitFor(
            () =>
                (host.getSnapshot().pendingJoinRequests?.length ?? 0) === 2 &&
                guestA.getSnapshot().awaitingApproval === true &&
                guestB.getSnapshot().awaitingApproval === true,
        );
        expect(guestA.getSnapshot().awaitingApproval).toBe(true);
        expect(guestB.getSnapshot().awaitingApproval).toBe(true);
        // Unapproved guests are not yet in `peers`.
        expect(host.getSnapshot().peers).toHaveLength(1);

        for (const req of host.getSnapshot().pendingJoinRequests ?? []) {
            host.approveJoinRequest(req.id);
        }

        const [guestASnap, guestBSnap] = await Promise.all([joinA, joinB]);
        expect(guestASnap.status).toBe('connected');
        expect(guestBSnap.status).toBe('connected');
        expect(host.getSnapshot().pendingJoinRequests ?? []).toHaveLength(0);
        await waitFor(() => host.getSnapshot().peers.length === 3);

        // Declining a guest rejects their joinSession cleanly without adding them.
        const guestCCache = path.join(tmpRoot, 'guest-c-cache');
        const guestC = new SessionManager({
            ...makeBridge(),
            cacheRoot: guestCCache,
            getCodeStyle: () => DEFAULT_STYLE,
            getHostWorkspaceRoot: () => null,
            listWorkspaceTree: async (root) => readWorkspaceTree(root).entries,
            onClockConfig: () => {},
            onCursor: () => {},
            onFileSaved: () => {},
            onPathDeleted: () => {},
            onPathRenamed: () => {},
            onPlaybackCommand: () => {},
            onStateChange: () => {},
            onYjsUpdate: () => {},
        });
        cleanups.push(() => guestC.leaveSession());
        const joinC = guestC.joinSession({
            displayName: 'Intruder',
            roomCode: 'reef-1234-test',
        });
        await waitFor(
            () => (host.getSnapshot().pendingJoinRequests?.length ?? 0) === 1,
        );
        const deniedReq = host.getSnapshot().pendingJoinRequests![0];
        expect(deniedReq.name).toBe('Intruder');
        host.denyJoinRequest(deniedReq.id);
        await expect(joinC).rejects.toThrow(/declined/i);
        expect(host.getSnapshot().peers).toHaveLength(3);

        // 1. Concurrent openFile on Guest A deduplicates and returns Host's dirty buffer (not stale disk).
        const [openedA, openedADup] = await Promise.all([
            guestA.openFile('main.sl'),
            guestA.openFile('main.sl'),
        ]);
        expect(openedA.content).toBe(dirtyHostPatch);
        expect(openedADup.content).toBe(dirtyHostPatch);
        expect(openedA.savedContent).toBe(diskPatch);

        // 2. Concurrent control commits from Host and Guest A while Guest B has NOT opened main.sl.
        const [r1, r2, r3, r4, r5] = await Promise.all([
            host.commitControlIntent({
                bufferPath: 'main.sl',
                group: ['cutoff'],
                kind: 'slider',
                label: 'Cutoff',
                value: 3.25,
            }),
            guestA.commitControlIntent({
                action: { type: 'gain', value: 4.1 },
                bufferPath: 'main.sl',
                kind: 'mixer',
                trackKey: 'bass',
            }),
            host.commitControlIntent({
                action: { type: 'pan', value: -0.4 },
                bufferPath: 'main.sl',
                kind: 'mixer',
                trackKey: 'bass',
            }),
            guestA.commitControlIntent({
                action: { prop: 'mute', type: 'state', value: true },
                bufferPath: 'main.sl',
                kind: 'mixer',
                trackKey: 'bass',
            }),
            host.commitControlIntent({
                action: { prop: 'solo', type: 'state', value: true },
                bufferPath: 'main.sl',
                kind: 'mixer',
                trackKey: 'bass',
            }),
        ]);
        expect([
            r1.applied,
            r2.applied,
            r3.applied,
            r4.applied,
            r5.applied,
        ]).toEqual([true, true, true, true, true]);

        await waitFor(
            () =>
                guestA.getDocContent('main.sl') ===
                    host.getDocContent('main.sl') &&
                (guestA.getDocContent('main.sl')?.includes('S__bass:') ??
                    false),
        );

        const syncedCode = guestA.getDocContent('main.sl')!;
        expect(syncedCode).toBe(host.getDocContent('main.sl'));
        expect(syncedCode).toContain(
            "const cutoff = $slider('Cutoff', 3.25, 0, 5)",
        );
        expect(syncedCode).toContain('gain: 4.1');
        expect(syncedCode).toContain('pan: -0.4');
        expect(syncedCode).toContain('S__bass:');
        const strict = parseShoreline(syncedCode, {
            cache: false,
            recover: false,
        });
        expect(strict.broken).toHaveLength(0);

        // Guest B never opened main.sl, so it received zero stray Yjs updates for main.sl.
        expect(guestBEvents.yjsUpdates).toHaveLength(0);
        // When Guest B later opens main.sl, it receives the exact converged state cleanly.
        const openedB = await guestB.openFile('main.sl');
        expect(openedB.content).toBe(syncedCode);

        // 3. Host saves -> it writes with version header without double-stamping.
        await host.saveFile('main.sl');
        const onDisk = await fsp.readFile(
            path.join(hostWorkspace, 'main.sl'),
            'utf8',
        );
        expect(onDisk).toBe(VERSION_HEADER + syncedCode);

        // 4. On-demand SHA-256 asset streaming & caching on Guest A.
        await guestA.ensureAssetsForSource(syncedCode);
        const expectedHash = createHash('sha256')
            .update(wavBytes)
            .digest('hex');
        const cachedBlob = await fsp.readFile(
            path.join(guestACache, 'blobs', expectedHash),
        );
        expect(Buffer.compare(cachedBlob, wavBytes)).toBe(0);
        const mirroredWav = await fsp.readFile(
            path.join(guestA.getSessionWorkspaceRoot()!, 'wavs', 'kick.wav'),
        );
        expect(Buffer.compare(mirroredWav, wavBytes)).toBe(0);

        // 5. Guest A triggers Play/Run and Stop -> all 3 peers receive synced commands with extracted tempo/time-sig.
        await guestA.requestPlaybackRun('main.sl', 'Immediate');
        await waitFor(
            () =>
                hostEvents.playbacks.length >= 1 &&
                guestAEvents.playbacks.length >= 1 &&
                guestBEvents.playbacks.length >= 1,
        );
        const hostRun = hostEvents.playbacks[0];
        const guestARun = guestAEvents.playbacks[0];
        const guestBRun = guestBEvents.playbacks[0];
        expect(hostRun.kind).toBe('run');
        expect(guestARun.kind).toBe('run');
        expect(guestBRun.kind).toBe('run');
        if (
            hostRun.kind === 'run' &&
            guestARun.kind === 'run' &&
            guestBRun.kind === 'run'
        ) {
            expect(guestARun.atBar).toBe(hostRun.atBar);
            expect(guestBRun.atBar).toBe(hostRun.atBar);
            expect(hostRun.clock.tempo).toBe(138);
            expect(hostRun.clock.numerator).toBe(3);
            expect(hostRun.clock.denominator).toBe(4);
            expect(guestARun.source).toBe(syncedCode);
        }

        await host.requestPlaybackStop();
        await waitFor(
            () =>
                hostEvents.playbacks.length >= 2 &&
                guestAEvents.playbacks.length >= 2 &&
                guestBEvents.playbacks.length >= 2,
        );
        expect(guestAEvents.playbacks[1].kind).toBe('stop');
        expect(guestBEvents.playbacks[1].kind).toBe('stop');

        // 6. Rename & delete propagate onPathRenamed / onPathDeleted events to guests.
        await guestA.openSharedEditor('extra.sl');
        await waitFor(
            () =>
                guestB.getSnapshot().openEditors?.includes('extra.sl') === true,
        );
        await host.renamePath('extra.sl', 'lead.sl');
        await waitFor(() => guestBEvents.renamed.length >= 1);
        expect(guestBEvents.renamed[0]).toEqual({
            newPath: 'lead.sl',
            oldPath: 'extra.sl',
        });

        // The rename arrives before the tab list with the new path, or the
        // guest would close the tab and open another.
        expect(guestBEvents.tabsAtRename[0]).toContain('extra.sl');

        await host.deletePath('lead.sl');
        await waitFor(() => guestBEvents.deleted.length >= 1);
        expect(guestBEvents.deleted[0]).toEqual({ path: 'lead.sl' });

        // 7. External disk modification on Host propagates to open Guest docs.
        const diskEdited = syncedCode + '\n// external edit';
        host.syncHostFileFromDisk('main.sl', diskEdited);
        await waitFor(() => guestA.getDocContent('main.sl') === diskEdited);
        expect(guestA.getDocContent('main.sl')).toBe(diskEdited);

        // 8. Live display-name updates propagate across Host and Guests without reconnecting.
        guestA.updateDisplayName('Cobalt Otter');
        await waitFor(() =>
            guestB.getSnapshot().peers.some((p) => p.name === 'Cobalt Otter'),
        );
        expect(
            host.getSnapshot().peers.some((p) => p.name === 'Cobalt Otter'),
        ).toBe(true);

        host.updateDisplayName('Amber Owl');
        await waitFor(
            () =>
                guestA.getSnapshot().hostName === 'Amber Owl' &&
                guestB.getSnapshot().peers.some((p) => p.name === 'Amber Owl'),
        );
        expect(
            guestB.getSnapshot().peers.some((p) => p.name === 'Amber Owl'),
        ).toBe(true);

        // 9. Cursor telemetry travels over `onCursor` without triggering `onStateChange` floods.
        const statesBefore = guestBEvents.states.length;
        guestA.updateLocalCursor({
            column: 5,
            filePath: 'main.sl',
            lineNumber: 2,
        });
        await waitFor(() =>
            guestBEvents.cursors.some(
                (c) =>
                    c.cursor?.filePath === 'main.sl' &&
                    c.cursor.lineNumber === 2 &&
                    c.cursor.column === 5,
            ),
        );
        // Active file changed once; moving caret within the same file should NOT emit state!
        const statesAfterFirst = guestBEvents.states.length;
        guestA.updateLocalCursor({
            column: 9,
            filePath: 'main.sl',
            lineNumber: 3,
        });
        await waitFor(() =>
            guestBEvents.cursors.some(
                (c) => c.cursor?.lineNumber === 3 && c.cursor.column === 9,
            ),
        );
        expect(countNonClockStates(guestBEvents.states, statesAfterFirst)).toBe(
            0,
        );
        expect(statesAfterFirst).toBeGreaterThanOrEqual(statesBefore);

        // 10. Live control apply: Guest A slider/button broadcasts to Host & Guest B (no echo to Guest A); Host broadcasts to both Guests.
        guestA.sendLiveControl({
            bufferPath: 'main.sl',
            group: [],
            kind: 'button',
            label: 'Trigger',
            mode: 'gate',
            pressed: true,
        });
        await waitFor(
            () =>
                hostEvents.controlApplies.length >= 1 &&
                guestBEvents.controlApplies.length >= 1,
        );
        expect(hostEvents.controlApplies[0]).toEqual({
            bufferPath: 'main.sl',
            group: [],
            kind: 'button',
            label: 'Trigger',
            mode: 'gate',
            pressed: true,
        });
        expect(guestBEvents.controlApplies[0]).toEqual(
            hostEvents.controlApplies[0],
        );
        expect(guestAEvents.controlApplies).toHaveLength(0);

        host.sendLiveControl({
            bufferPath: 'main.sl',
            group: [],
            kind: 'slider',
            label: 'Cutoff',
            value: 3.25,
        });
        await waitFor(
            () =>
                guestAEvents.controlApplies.length >= 1 &&
                guestBEvents.controlApplies.length >= 2,
        );
        expect(guestAEvents.controlApplies[0]).toEqual({
            bufferPath: 'main.sl',
            group: [],
            kind: 'slider',
            label: 'Cutoff',
            value: 3.25,
        });

        // 10b. Shared open editors (including untitled buffers): create, open, promote, and close sync across all peers.
        const createdUntitled = await guestA.createUntitledBuffer(
            "scratch: $sine('c4')\n",
        );
        expect(createdUntitled.path).toBe('untitled:1');
        await waitFor(
            () =>
                (host.getSnapshot().openEditors ?? []).includes('untitled:1') &&
                (guestA.getSnapshot().openEditors ?? []).includes(
                    'untitled:1',
                ) &&
                (guestB.getSnapshot().openEditors ?? []).includes('untitled:1'),
        );
        const openedUntitledB = await guestB.openFile('untitled:1');
        expect(openedUntitledB.content).toBe("scratch: $sine('c4')\n");

        // The creator's edit builds on the host's insertion of the text, so
        // every peer holds one copy with the edit in it.
        const creatorDoc = new Y.Doc();
        Y.applyUpdate(creatorDoc, guestA.getDocState('untitled:1')!);
        const beforeEdit = Y.encodeStateVector(creatorDoc);
        creatorDoc.getText('content').insert(5, 'X');
        guestA.applyLocalYjsUpdate(
            'untitled:1',
            Y.encodeStateAsUpdate(creatorDoc, beforeEdit),
            'typing',
        );
        const editedUntitled = "scratXch: $sine('c4')\n";
        await waitFor(
            () =>
                host.getDocContent('untitled:1') === editedUntitled &&
                guestB.getDocContent('untitled:1') === editedUntitled,
        );
        expect(guestA.getDocContent('untitled:1')).toBe(editedUntitled);

        // Promote shared untitled buffer to a real workspace file
        const promoted = await host.promoteUntitled(
            'untitled:1',
            'promoted.sl',
            "scratch: $sine('e4')\n",
        );
        expect(promoted.path).toBe('promoted.sl');
        await waitFor(
            () =>
                !(host.getSnapshot().openEditors ?? []).includes(
                    'untitled:1',
                ) &&
                (host.getSnapshot().openEditors ?? []).includes(
                    'promoted.sl',
                ) &&
                (guestA.getSnapshot().openEditors ?? []).includes(
                    'promoted.sl',
                ),
        );

        // Closing a shared editor removes it for all peers
        await guestA.closeSharedEditor('promoted.sl');
        await waitFor(
            () =>
                !(host.getSnapshot().openEditors ?? []).includes(
                    'promoted.sl',
                ) &&
                !(guestB.getSnapshot().openEditors ?? []).includes(
                    'promoted.sl',
                ),
        );

        // 11. Host leaving cleanly notifies Guests with hostLeaving and disconnects them.
        await host.leaveSession();
        await waitFor(() => guestA.getSnapshot().status === 'disconnected');
        expect(guestA.getSnapshot().error).toMatch(/Host ended/i);
    }, 25_000);

    it('delays eval and shows asset sync progress for uncached samples (stopped & live), skips banner when cached, and cancels without stopping playback', async () => {
        const testnet = await createTestnet(3);
        cleanups.push(() => testnet.destroy());
        process.env.MODULAR_SESSION_BOOTSTRAP = testnet.bootstrap
            .map((b) => `${b.host}:${b.port}`)
            .join(',');

        const tmpRoot = await fsp.mkdtemp(
            path.join(os.tmpdir(), 'shoreline-asset-barrier-test-'),
        );
        cleanups.push(() => fsp.rm(tmpRoot, { force: true, recursive: true }));

        const hostWorkspace = path.join(tmpRoot, 'host-ws');
        const hostCache = path.join(tmpRoot, 'host-cache');
        const guestCache = path.join(tmpRoot, 'guest-cache');
        await fsp.mkdir(path.join(hostWorkspace, 'wavs'), { recursive: true });

        // 1.5 MiB samples so multiple 256 KiB chunks stream across the P2P connection.
        const bigA = randomBytes(1_500_000);
        const bigB = randomBytes(1_500_000);
        await fsp.writeFile(path.join(hostWorkspace, 'wavs', 'bigA.wav'), bigA);
        await fsp.writeFile(
            path.join(hostWorkspace, 'main.sl'),
            "trackA: $sampler('/wavs/bigA.wav', 5)\n",
        );

        const hostStates: SessionSnapshot[] = [];
        const guestStates: SessionSnapshot[] = [];
        const hostPlaybacks: SessionPlaybackCommand[] = [];
        const guestPlaybacks: SessionPlaybackCommand[] = [];

        // Gate Guest prepare on a specific asset path so we can deterministically
        // verify that Host holds eval until Guest finishes downloading AND preparing,
        // and can test cancelling mid-sync.
        let releasePrepare: (() => void) | null = null;
        let prepareGate: Promise<void> | null = null;
        let gatedPath: string | null = null;
        const preparedPaths: string[] = [];

        const host = new SessionManager({
            ...makeBridge(),
            cacheRoot: hostCache,
            getCodeStyle: () => DEFAULT_STYLE,
            getHostWorkspaceRoot: () => hostWorkspace,
            listWorkspaceTree: async (root) => readWorkspaceTree(root).entries,
            onClockConfig: () => {},
            onFileSaved: () => {},
            onPlaybackCommand: (cmd) => hostPlaybacks.push(cmd),
            onStateChange: (s) => hostStates.push(s),
            onYjsUpdate: () => {},
            validatePlaybackCandidate: async (_bufferPath, source) => {
                // Simulate dynamic asset access (e.g. computed path resolved at runtime).
                const accessedAssets: string[] = [];
                if (source.includes('dynamicBigC')) {
                    accessedAssets.push('wavs/bigC.wav');
                }
                return { accessedAssets };
            },
        });
        cleanups.push(() => host.leaveSession());

        const guest = new SessionManager({
            ...makeBridge(),
            cacheRoot: guestCache,
            getCodeStyle: () => DEFAULT_STYLE,
            getHostWorkspaceRoot: () => null,
            listWorkspaceTree: async (root) => readWorkspaceTree(root).entries,
            onClockConfig: () => {},
            onFileSaved: () => {},
            onPlaybackCommand: (cmd) => guestPlaybacks.push(cmd),
            onStateChange: (s) => guestStates.push(s),
            onYjsUpdate: () => {},
            prepareSessionPatch: async (_buf, _src, assets) => {
                const paths = assets.map((entry) => entry.path);
                preparedPaths.push(...paths);
                if (prepareGate && gatedPath && paths.includes(gatedPath)) {
                    await prepareGate;
                }
            },
        });
        cleanups.push(() => guest.leaveSession());

        const hostSnap = await host.hostSession({ displayName: 'Host' });
        const joinP = guest.joinSession({
            displayName: 'Guest',
            roomCode: hostSnap.roomCode!,
        });
        await waitFor(
            () => (host.getSnapshot().pendingJoinRequests?.length ?? 0) > 0,
        );
        host.approveJoinRequest(host.getSnapshot().pendingJoinRequests![0].id);
        await joinP;
        await waitFor(() => host.getSnapshot().peers.length === 2);

        // 1. Starting from stopped with uncached bigA.wav:
        //    Host MUST hold playback until Guest downloads & prepares bigA.wav,
        //    and BOTH Host and Guest must observe non-null assetSync progress.
        gatedPath = 'wavs/bigA.wav';
        prepareGate = new Promise<void>((resolve) => {
            releasePrepare = resolve;
        });
        const run1 = host.requestPlaybackRun('main.sl', 'Immediate');

        await waitFor(() => preparedPaths.includes('wavs/bigA.wav'));
        // While Guest is still inside prepareSessionPatch, Host must NOT have broadcast playback yet!
        expect(hostPlaybacks).toHaveLength(0);
        expect(guestPlaybacks).toHaveLength(0);
        // Both Host and Guest saw the progress banner during transfer.
        await waitFor(
            () =>
                hostStates.some(
                    (s) =>
                        s.assetSync !== null &&
                        s.assetSync !== undefined &&
                        s.assetSync.bytesTotal === bigA.byteLength,
                ) &&
                guestStates.some(
                    (s) =>
                        s.assetSync !== null &&
                        s.assetSync !== undefined &&
                        s.assetSync.bytesTotal === bigA.byteLength,
                ),
        );

        releasePrepare!();
        prepareGate = null;
        await run1;
        await waitFor(
            () => hostPlaybacks.length === 1 && guestPlaybacks.length === 1,
        );
        expect(host.getSnapshot().assetSync).toBeNull();
        expect(guest.getSnapshot().assetSync).toBeNull();

        // 2. Stop and restart with bigA.wav ALREADY cached everywhere -> ZERO banner flicker!
        await host.requestPlaybackStop();
        await waitFor(
            () => hostPlaybacks.length === 2 && guestPlaybacks.length === 2,
        );
        const hostStateCountBeforeRestart = hostStates.length;
        const guestStateCountBeforeRestart = guestStates.length;

        await host.requestPlaybackRun('main.sl', 'Immediate');
        await waitFor(
            () => hostPlaybacks.length === 3 && guestPlaybacks.length === 3,
        );
        const restartHostSyncs = hostStates
            .slice(hostStateCountBeforeRestart)
            .filter((s) => s.assetSync != null);
        const restartGuestSyncs = guestStates
            .slice(guestStateCountBeforeRestart)
            .filter((s) => s.assetSync != null);
        expect(restartHostSyncs).toHaveLength(0);
        expect(restartGuestSyncs).toHaveLength(0);

        // 3. While ALREADY PLAYING, drop a brand-new large sample bigB.wav and have the Guest edit main.sl to use it:
        //    Barrier MUST run while playing too, delay eval until Guest finishes downloading & preparing,
        //    and show progress on both Host and Guest (only counting the 1 newly added uncached asset!).
        await fsp.writeFile(path.join(hostWorkspace, 'wavs', 'bigB.wav'), bigB);
        await host.refreshHostWorkspace();
        await rewrite(
            guest,
            host,
            'main.sl',
            "trackA: $sampler('/wavs/bigA.wav', 5)\ntrackB: $sampler('/wavs/bigB.wav', 5)\n",
        );

        const hostStatesBeforeLive = hostStates.length;
        const guestStatesBeforeLive = guestStates.length;
        gatedPath = 'wavs/bigB.wav';
        prepareGate = new Promise<void>((resolve) => {
            releasePrepare = resolve;
        });

        const liveRun = guest.requestPlaybackRun('main.sl', 'NextBar');
        await waitFor(() => preparedPaths.includes('wavs/bigB.wav'));
        // Still held at 3 playbacks — eval has NOT fired yet!
        expect(hostPlaybacks).toHaveLength(3);
        expect(guestPlaybacks).toHaveLength(3);
        await waitFor(
            () =>
                hostStates
                    .slice(hostStatesBeforeLive)
                    .some(
                        (s) =>
                            s.assetSync?.assetCount === 1 &&
                            s.assetSync.bytesTotal === bigB.byteLength,
                    ) &&
                guestStates
                    .slice(guestStatesBeforeLive)
                    .some(
                        (s) =>
                            s.assetSync?.assetCount === 1 &&
                            s.assetSync.bytesTotal === bigB.byteLength,
                    ),
        );

        releasePrepare!();
        prepareGate = null;
        await liveRun;
        await waitFor(
            () => hostPlaybacks.length === 4 && guestPlaybacks.length === 4,
        );
        expect(host.getSnapshot().assetSync).toBeNull();
        expect(guest.getSnapshot().assetSync).toBeNull();

        // 4. Dynamically computed sample path dropped on disk WITHOUT prior refreshHostWorkspace:
        //    Host auto-refreshes manifest from accessedAssets, syncs bigC.wav, and cancelling via
        //    guest.cancelAssetSync() aborts the pending update WITHOUT stopping active playback!
        const bigC = randomBytes(1_000_000);
        await fsp.writeFile(path.join(hostWorkspace, 'wavs', 'bigC.wav'), bigC);
        await rewrite(
            guest,
            host,
            'main.sl',
            "const dynamicBigC = '/wavs/' + 'big' + 'C.wav'\ntrackA: $sampler('/wavs/bigA.wav', 5)\ntrackC: $sampler(dynamicBigC, 5)\n",
        );

        gatedPath = 'wavs/bigC.wav';
        prepareGate = new Promise<void>((resolve) => {
            releasePrepare = resolve;
        });
        // The Guest's own run reaches it over RPC as a typed outcome.
        const cancelRun = guest.requestPlaybackRun('main.sl', 'NextBar');
        await waitFor(() => preparedPaths.includes('wavs/bigC.wav'));
        await waitFor(() => host.getSnapshot().assetSync !== null);

        // Guest cancels the pending sync — playback must NOT receive a stop command!
        const cancelled = await guest.cancelAssetSync();
        expect(cancelled).toBe(true);
        releasePrepare!();
        prepareGate = null;
        expect(await cancelRun).toEqual({ kind: 'cancelled' });
        expect(hostPlaybacks).toHaveLength(4);
        expect(guestPlaybacks).toHaveLength(4);
        expect(host.getSnapshot().assetSync).toBeNull();
        await waitFor(() => guest.getSnapshot().assetSync === null);
    }, 30_000);

    it('defers quantized tempo/time-sig changes to atBar and prepares patches on both peers before commit', async () => {
        const testnet = await createTestnet(3);
        cleanups.push(() => testnet.destroy());
        process.env.MODULAR_SESSION_BOOTSTRAP = testnet.bootstrap
            .map((b) => `${b.host}:${b.port}`)
            .join(',');

        const tmpRoot = await fsp.mkdtemp(
            path.join(os.tmpdir(), 'shoreline-2phase-test-'),
        );
        cleanups.push(() => fsp.rm(tmpRoot, { force: true, recursive: true }));

        const hostWorkspace = path.join(tmpRoot, 'host-ws');
        const hostCache = path.join(tmpRoot, 'host-cache');
        const guestCache = path.join(tmpRoot, 'guest-cache');
        await fsp.mkdir(hostWorkspace, { recursive: true });

        await fsp.writeFile(
            path.join(hostWorkspace, 'song.sl'),
            "$setTempo(120)\nbass: $saw('c2')\n",
        );

        const hostPlaybacks: SessionPlaybackCommand[] = [];
        const guestPlaybacks: SessionPlaybackCommand[] = [];
        const hostStates: SessionSnapshot[] = [];
        const guestStates: SessionSnapshot[] = [];
        const events: string[] = [];
        let guestPrepareGate: Promise<void> | null = null;
        let releaseGuestPrepare: (() => void) | null = null;
        let hostDiscards = 0;
        let guestDiscards = 0;

        const host = new SessionManager({
            ...makeBridge(),
            cacheRoot: hostCache,
            discardPreparedSessionPatch: () => {
                hostDiscards += 1;
            },
            getCodeStyle: () => DEFAULT_STYLE,
            getHostWorkspaceRoot: () => hostWorkspace,
            listWorkspaceTree: async (root) => readWorkspaceTree(root).entries,
            onClockConfig: () => {},
            onFileSaved: () => {},
            onPlaybackCommand: (cmd) => {
                events.push(`host:commit:${cmd.kind}`);
                hostPlaybacks.push(cmd);
            },
            onStateChange: (s) => hostStates.push(s),
            onYjsUpdate: () => {},
            prepareSessionPatch: async (_buf, src) => {
                events.push(`host:prepare:${src.trim()}`);
            },
        });
        cleanups.push(() => host.leaveSession());

        const guest = new SessionManager({
            ...makeBridge(),
            cacheRoot: guestCache,
            discardPreparedSessionPatch: () => {
                guestDiscards += 1;
            },
            getCodeStyle: () => DEFAULT_STYLE,
            getHostWorkspaceRoot: () => null,
            listWorkspaceTree: async (root) => readWorkspaceTree(root).entries,
            onClockConfig: () => {},
            onFileSaved: () => {},
            onPlaybackCommand: (cmd) => {
                events.push(`guest:commit:${cmd.kind}`);
                guestPlaybacks.push(cmd);
            },
            onStateChange: (s) => guestStates.push(s),
            onYjsUpdate: () => {},
            prepareSessionPatch: async (_buf, src, _assets, signal) => {
                events.push(`guest:prepare:start:${src.trim()}`);
                if (guestPrepareGate) {
                    await Promise.race([
                        guestPrepareGate,
                        new Promise<void>((resolve) => {
                            if (signal.aborted) {
                                resolve();
                                return;
                            }
                            signal.addEventListener('abort', () => resolve(), {
                                once: true,
                            });
                        }),
                    ]);
                }
                if (!signal.aborted) {
                    events.push(`guest:prepare:done:${src.trim()}`);
                }
            },
        });
        cleanups.push(() => guest.leaveSession());

        const hosted = await host.hostSession({ displayName: 'Host' });
        const joinPromise = guest.joinSession({
            displayName: 'Guest',
            roomCode: hosted.roomCode!,
        });
        await waitFor(
            () => (host.getSnapshot().pendingJoinRequests?.length ?? 0) > 0,
        );
        host.approveJoinRequest(host.getSnapshot().pendingJoinRequests![0].id);
        await joinPromise;
        await waitFor(() => host.getSnapshot().peers.length === 2);

        // 1. Start from stopped with a gated guest prepare: playback commit MUST
        //    hold until BOTH Host and Guest finish prepareSessionPatch, with ZERO
        //    assetSync banner flicker since no files are transferring.
        guestPrepareGate = new Promise<void>((resolve) => {
            releaseGuestPrepare = resolve;
        });
        const startRun = host.requestPlaybackRun('song.sl', 'Immediate');
        await waitFor(() =>
            events.some((e) => e.startsWith('guest:prepare:start:')),
        );
        await waitFor(() => events.some((e) => e.startsWith('host:prepare:')));
        // Still waiting on guest prepare -> neither peer has committed yet!
        expect(hostPlaybacks).toHaveLength(0);
        expect(guestPlaybacks).toHaveLength(0);
        expect(hostStates.every((s) => s.assetSync === null)).toBe(true);
        expect(guestStates.every((s) => s.assetSync === null)).toBe(true);

        releaseGuestPrepare!();
        guestPrepareGate = null;
        const cmd1 = await startRun;
        await waitFor(
            () => hostPlaybacks.length === 1 && guestPlaybacks.length === 1,
        );
        expect(cmd1.kind).toBe('run');
        if (cmd1.kind === 'run') {
            expect(cmd1.clock.tempo).toBe(120);
            expect(cmd1.clock.nextTempo).toBeUndefined();
        }
        // Ordering invariant: both prepares finished strictly before host commit.
        const commitIdx = events.indexOf('host:commit:run');
        expect(commitIdx).toBeGreaterThan(
            events.findIndex((e) => e.startsWith('guest:prepare:done:')),
        );
        expect(commitIdx).toBeGreaterThan(
            events.findIndex((e) => e.startsWith('host:prepare:')),
        );

        // 2. Queued NextBar tempo change: primary clock MUST remain at 120 BPM
        //    and schedule nextTempo = 160 at `atBar` instead of jumping early!
        await host.writeFileContent(
            'song.sl',
            "$setTempo(160)\nbass: $saw('c2')\n",
        );
        const cmd2 = await host.requestPlaybackRun('song.sl', 'NextBar');
        await waitFor(() => guestPlaybacks.length === 2);
        expect(cmd2.kind).toBe('run');
        if (cmd2.kind === 'run') {
            expect(cmd2.atBar).toBeTypeOf('number');
            expect(cmd2.clock.tempo).toBe(120);
            expect(cmd2.clock.nextOriginBar).toBe(cmd2.atBar);
            expect(cmd2.clock.nextTempo).toBe(160);
            expect(cmd2.clock.nextNumerator).toBe(4);
            expect(cmd2.clock.nextDenominator).toBe(4);
        }
        const guestCmd2 = guestPlaybacks[1];
        expect(guestCmd2.kind).toBe('run');
        if (guestCmd2.kind === 'run' && cmd2.kind === 'run') {
            expect(guestCmd2.clock.tempo).toBe(120);
            expect(guestCmd2.clock.nextOriginBar).toBe(cmd2.atBar);
            expect(guestCmd2.clock.nextTempo).toBe(160);
        }

        // 3. Reverting back to 120 BPM on a new NextBar clears the pending transition.
        await host.writeFileContent(
            'song.sl',
            "$setTempo(120)\nbass: $saw('c2')\n",
        );
        const cmd3 = await host.requestPlaybackRun('song.sl', 'NextBar');
        expect(cmd3.kind).toBe('run');
        if (cmd3.kind === 'run') {
            expect(cmd3.clock.tempo).toBe(120);
            expect(cmd3.clock.nextOriginBar).toBeUndefined();
            expect(cmd3.clock.nextTempo).toBeUndefined();
        }

        // 4. Cancelling during guest prepare discards staged patches on both peers
        //    and keeps live playback running.
        await host.writeFileContent(
            'song.sl',
            "$setTempo(140)\nbass: $saw('d2')\n",
        );
        guestPrepareGate = new Promise<void>((resolve) => {
            releaseGuestPrepare = resolve;
        });
        const discardsBefore = { guest: guestDiscards, host: hostDiscards };
        const abortedRun = host.requestPlaybackRun('song.sl', 'NextBar');
        await waitFor(() => events.some((e) => e.includes("$saw('d2')")));
        expect(await host.cancelAssetSync()).toBe(true);
        releaseGuestPrepare!();
        guestPrepareGate = null;
        expect(await abortedRun).toEqual({ kind: 'cancelled' });
        await waitFor(
            () =>
                hostDiscards > discardsBefore.host &&
                guestDiscards > discardsBefore.guest,
        );
        expect(hostPlaybacks).toHaveLength(3);

        // 5. A run superseded mid-prepare leaves the newer run's staged patch
        //    and barrier alone, and the newer run commits.
        await host.writeFileContent(
            'song.sl',
            "$setTempo(140)\nbass: $saw('e2')\n",
        );
        guestPrepareGate = new Promise<void>((resolve) => {
            releaseGuestPrepare = resolve;
        });
        const hostDiscardsBefore = hostDiscards;
        const supersededRun = host.requestPlaybackRun('song.sl', 'NextBar');
        await waitFor(() => events.some((e) => e.includes("$saw('e2')")));
        await host.writeFileContent(
            'song.sl',
            "$setTempo(140)\nbass: $saw('f2')\n",
        );
        const newerRun = host.requestPlaybackRun('song.sl', 'NextBar');
        expect(await supersededRun).toEqual({ kind: 'cancelled' });
        expect(hostDiscards).toBe(hostDiscardsBefore);
        await waitFor(() =>
            events.some((e) =>
                e.startsWith(
                    "guest:prepare:start:$setTempo(140)\nbass: $saw('f2')",
                ),
            ),
        );
        releaseGuestPrepare!();
        guestPrepareGate = null;
        const newerCmd = await newerRun;
        expect(newerCmd.kind === 'run' && newerCmd.source).toContain(
            "$saw('f2')",
        );
        expect(hostDiscards).toBe(hostDiscardsBefore);
    }, 30_000);

    it('streams live slider updates, enforces symmetric control locks, and resets transport on patch switch', async () => {
        const testnet = await createTestnet(3);
        cleanups.push(() => testnet.destroy());
        process.env.MODULAR_SESSION_BOOTSTRAP = testnet.bootstrap
            .map((b) => `${b.host}:${b.port}`)
            .join(',');

        const tmpRoot = await fsp.mkdtemp(
            path.join(os.tmpdir(), 'shoreline-live-ctrl-'),
        );
        cleanups.push(() => fsp.rm(tmpRoot, { force: true, recursive: true }));

        const hostDir = path.join(tmpRoot, 'host-ws');
        const hostCache = path.join(tmpRoot, 'host-cache');
        const guestCache = path.join(tmpRoot, 'guest-cache');
        await fsp.mkdir(hostDir, { recursive: true });
        await fsp.writeFile(
            path.join(hostDir, 'a.sl'),
            "$setTempo(120)\nbass: $saw('c2').lpf($slider('Cutoff', 2, 0, 5))\n",
            'utf8',
        );
        await fsp.writeFile(
            path.join(hostDir, 'b.sl'),
            "$setTempo(95)\nlead: $sine('e4')\n",
            'utf8',
        );

        const hostApplies: SessionControlApplyEvent[] = [];
        const guestApplies: SessionControlApplyEvent[] = [];
        const guestPlaybacks: SessionPlaybackCommand[] = [];

        const host = new SessionManager({
            ...makeBridge(),
            cacheRoot: hostCache,
            getCodeStyle: () => DEFAULT_STYLE,
            getHostWorkspaceRoot: () => hostDir,
            listWorkspaceTree: async (root) => readWorkspaceTree(root).entries,
            onClockConfig: () => {},
            onControlApply: (e) => hostApplies.push(e),
            onFileSaved: () => {},
            onPlaybackCommand: () => {},
            onStateChange: () => {},
            onYjsUpdate: () => {},
        });
        const guest = new SessionManager({
            ...makeBridge(),
            cacheRoot: guestCache,
            getCodeStyle: () => DEFAULT_STYLE,
            getHostWorkspaceRoot: () => null,
            listWorkspaceTree: async (root) => readWorkspaceTree(root).entries,
            onClockConfig: () => {},
            onControlApply: (e) => guestApplies.push(e),
            onFileSaved: () => {},
            onPlaybackCommand: (cmd) => guestPlaybacks.push(cmd),
            onStateChange: () => {},
            onYjsUpdate: () => {},
        });
        cleanups.push(() => guest.leaveSession());
        cleanups.push(() => host.leaveSession());

        const hostSnap = await host.hostSession({ displayName: 'Host' });
        const joinPromise = guest.joinSession({
            displayName: 'Guest',
            roomCode: hostSnap.roomCode!,
        });
        await waitFor(
            () => (host.getSnapshot().pendingJoinRequests?.length ?? 0) === 1,
        );
        host.approveJoinRequest(host.getSnapshot().pendingJoinRequests![0].id);
        await joinPromise;
        await guest.openFile('a.sl');

        // 1. Host locks slider and streams live updates -> Guest sees lock and live updates
        const lockId = 'slider:Cutoff';
        host.setControlLock('a.sl', lockId, true);
        await waitFor(
            () =>
                guest.getSnapshot().controlLocks?.['a.sl']?.[lockId]?.peerId ===
                hostSnap.selfId,
        );
        host.sendLiveControl({
            bufferPath: 'a.sl',
            group: [],
            kind: 'slider',
            label: 'Cutoff',
            live: true,
            value: 3.25,
        });
        await waitFor(() =>
            guestApplies.some(
                (e) =>
                    e.kind === 'slider' && e.live === true && e.value === 3.25,
            ),
        );

        // 2. While Host holds lock, Guest's conflicting live updates AND commit are blocked!
        const hostAppliesBefore = hostApplies.length;
        guest.sendLiveControl({
            bufferPath: 'a.sl',
            group: [],
            kind: 'slider',
            label: 'Cutoff',
            live: true,
            value: 0.5,
        });
        const blockedCommit = await guest.commitControlIntent({
            bufferPath: 'a.sl',
            group: [],
            kind: 'slider',
            label: 'Cutoff',
            value: 0.5,
        });
        expect(blockedCommit).toEqual({ applied: false, reason: 'locked' });
        expect(hostApplies.length).toBe(hostAppliesBefore);

        // 3. Host releases -> Guest acquires lock -> Host is symmetrically blocked!
        host.setControlLock('a.sl', lockId, false);
        await waitFor(
            () =>
                guest.getSnapshot().controlLocks?.['a.sl']?.[lockId] ===
                undefined,
        );
        guest.setControlLock('a.sl', lockId, true);
        const guestId = guest.getSnapshot().selfId!;
        await waitFor(
            () =>
                host.getSnapshot().controlLocks?.['a.sl']?.[lockId]?.peerId ===
                guestId,
        );
        const hostBlockedCommit = await host.commitControlIntent({
            bufferPath: 'a.sl',
            group: [],
            kind: 'slider',
            label: 'Cutoff',
            value: 4.9,
        });
        expect(hostBlockedCommit).toEqual({ applied: false, reason: 'locked' });

        // Guest sends live + final update cleanly while holding the lock
        guest.sendLiveControl({
            bufferPath: 'a.sl',
            group: [],
            kind: 'slider',
            label: 'Cutoff',
            live: true,
            value: 4.1,
        });
        await waitFor(() =>
            hostApplies.some(
                (e) =>
                    e.kind === 'slider' && e.live === true && e.value === 4.1,
            ),
        );
        guest.setControlLock('a.sl', lockId, false);
        await waitFor(
            () =>
                host.getSnapshot().controlLocks?.['a.sl']?.[lockId] ===
                undefined,
        );

        // 4. Switching patches (a.sl -> b.sl) restarts transport:
        //    NextBar schedules nextResetBar: true at atBar with b.sl's tempo;
        //    Immediate resets originBar: 0 and atBar: 0 immediately!
        await host.requestPlaybackRun('a.sl', 'Immediate');
        await waitFor(() => guestPlaybacks.length === 1);

        const switchNextBar = await host.requestPlaybackRun('b.sl', 'NextBar');
        await waitFor(() => guestPlaybacks.length === 2);
        expect(switchNextBar.kind).toBe('run');
        if (switchNextBar.kind === 'run') {
            expect(switchNextBar.atBar).toBeTypeOf('number');
            expect(switchNextBar.clock.nextResetBar).toBe(true);
            expect(switchNextBar.clock.nextOriginBar).toBe(switchNextBar.atBar);
            expect(switchNextBar.clock.nextTempo).toBe(95);
        }

        const switchImmediate = await host.requestPlaybackRun(
            'a.sl',
            'Immediate',
        );
        await waitFor(() => guestPlaybacks.length === 3);
        expect(switchImmediate.kind).toBe('run');
        if (switchImmediate.kind === 'run') {
            expect(switchImmediate.atBar).toBe(0);
            expect(switchImmediate.clock.originBar).toBe(0);
            expect(switchImmediate.clock.tempo).toBe(120);
        }

        // 5. Disconnecting guest auto-releases any held control lock!
        guest.setControlLock('a.sl', lockId, true);
        await waitFor(
            () =>
                host.getSnapshot().controlLocks?.['a.sl']?.[lockId]?.peerId ===
                guestId,
        );
        await guest.leaveSession();
        await waitFor(
            () =>
                host.getSnapshot().controlLocks?.['a.sl']?.[lockId] ===
                undefined,
        );
    }, 30_000);

    it('resets tempo to 120 when unset, keeps live immediate controls clean, and shows assetSync for late-joining guests', async () => {
        const testnet = await createTestnet(3);
        cleanups.push(() => testnet.destroy());
        process.env.MODULAR_SESSION_BOOTSTRAP = testnet.bootstrap
            .map((b) => `${b.host}:${b.port}`)
            .join(',');

        const tmpRoot = await fsp.mkdtemp(
            path.join(os.tmpdir(), 'shoreline-session-fixes-'),
        );
        cleanups.push(() => fsp.rm(tmpRoot, { force: true, recursive: true }));

        const ws = path.join(tmpRoot, 'host-ws');
        const hostCache = path.join(tmpRoot, 'host-cache');
        const guestCache = path.join(tmpRoot, 'guest-cache');
        const lateGuestCache = path.join(tmpRoot, 'late-guest-cache');
        await fsp.mkdir(ws, { recursive: true });

        const sampleBytes = Buffer.alloc(64 * 1024, 0x42);
        await fsp.writeFile(path.join(ws, 'loop.wav'), sampleBytes);
        await fsp.writeFile(
            path.join(ws, 'fast.sl'),
            "$setTempo(140)\nbass: $saw('c2')\n",
            'utf8',
        );
        await fsp.writeFile(
            path.join(ws, 'defaultTempo.sl'),
            [
                "bass: $saw('c2').lpf($slider('cut', 500, 100, 2000))",
                "lead: $sine('e4').gain($toggleBtn('en', false))",
            ].join('\n'),
            'utf8',
        );
        await fsp.writeFile(
            path.join(ws, 'withAsset.sl'),
            "s: $sampler('loop.wav', $`x ~ x ~`)\n",
            'utf8',
        );

        const hostPlaybacks: SessionPlaybackCommand[] = [];
        const guestPlaybacks: SessionPlaybackCommand[] = [];

        const host = new SessionManager({
            ...makeBridge(),
            cacheRoot: hostCache,
            getCodeStyle: () => DEFAULT_STYLE,
            getHostWorkspaceRoot: () => ws,
            listWorkspaceTree: async (root) => readWorkspaceTree(root).entries,
            onClockConfig: () => {},
            onControlApply: () => {},
            onCursor: () => {},
            onFileSaved: () => {},
            onPathDeleted: () => {},
            onPathRenamed: () => {},
            onPlaybackCommand: (cmd) => hostPlaybacks.push(cmd),
            onStateChange: () => {},
            onYjsUpdate: () => {},
        });
        const guest = new SessionManager({
            ...makeBridge(),
            cacheRoot: guestCache,
            getCodeStyle: () => DEFAULT_STYLE,
            getHostWorkspaceRoot: () => null,
            listWorkspaceTree: async (root) => readWorkspaceTree(root).entries,
            onClockConfig: () => {},
            onControlApply: () => {},
            onCursor: () => {},
            onFileSaved: () => {},
            onPathDeleted: () => {},
            onPathRenamed: () => {},
            onPlaybackCommand: (cmd) => guestPlaybacks.push(cmd),
            onStateChange: () => {},
            onYjsUpdate: () => {},
        });
        cleanups.push(() => guest.leaveSession());
        cleanups.push(() => host.leaveSession());

        const hostSnap = await host.hostSession({ displayName: 'Host' });
        const joinPromise = guest.joinSession({
            displayName: 'Guest',
            roomCode: hostSnap.roomCode!,
        });
        await waitFor(
            () => (host.getSnapshot().pendingJoinRequests?.length ?? 0) === 1,
        );
        host.approveJoinRequest(host.getSnapshot().pendingJoinRequests![0].id);
        await joinPromise;

        // 1. Start fast.sl at 140 BPM, then switch to defaultTempo.sl (no $setTempo):
        //    tempo must reset back to 120 BPM (4/4) on both Host and Guest.
        const fastCmd = await host.requestPlaybackRun('fast.sl', 'Immediate');
        expect(fastCmd.kind).toBe('run');
        if (fastCmd.kind === 'run') {
            expect(fastCmd.clock.tempo).toBe(140);
        }
        await waitFor(() => guestPlaybacks.length === 1);

        const defaultCmd = await host.requestPlaybackRun(
            'defaultTempo.sl',
            'Immediate',
        );
        await waitFor(() => guestPlaybacks.length === 2);
        expect(defaultCmd.kind).toBe('run');
        if (defaultCmd.kind === 'run') {
            expect(defaultCmd.clock.tempo).toBe(120);
            expect(defaultCmd.clock.numerator).toBe(4);
            expect(defaultCmd.clock.denominator).toBe(4);
        }
        const guestDefaultCmd = guestPlaybacks[1];
        expect(guestDefaultCmd.kind).toBe('run');
        if (guestDefaultCmd.kind === 'run') {
            expect(guestDefaultCmd.clock.tempo).toBe(120);
        }

        // 2. Immediate live controls (mute, toggle button) update the committed
        //    baseline on Host so they produce ZERO fake dirty facet claims and
        //    survive another peer's Cmd+Enter without being reverted!
        const muteRes = await guest.commitControlIntent({
            action: { prop: 'mute', type: 'state', value: true },
            bufferPath: 'defaultTempo.sl',
            kind: 'mixer',
            trackKey: 'bass',
        });
        expect(muteRes.applied).toBe(true);
        const toggleRes = await guest.commitControlIntent({
            bufferPath: 'defaultTempo.sl',
            group: ['lead'],
            kind: 'button',
            label: 'en',
            pressed: true,
        });
        expect(toggleRes.applied).toBe(true);

        // Zero dirty claims created for live mute or live toggle button!
        const claimsAfterLive =
            host.getSnapshot().claims?.['defaultTempo.sl'] ?? {};
        expect(Object.keys(claimsAfterLive)).toEqual([]);

        // Code-only mixer edit DOES stay dirty and claimed!
        const codeOnlyRes = await guest.commitControlIntent({
            action: { prop: 'solo', type: 'state', value: true },
            bufferPath: 'defaultTempo.sl',
            codeOnly: true,
            kind: 'mixer',
            trackKey: 'bass',
        });
        expect(codeOnlyRes.applied).toBe(true);
        await waitFor(() => {
            const claims = host.getSnapshot().claims?.['defaultTempo.sl'] ?? {};
            return Object.keys(claims).length > 0;
        });

        // Host running Cmd+Enter preserves Guest's live mute & live toggle while
        // keeping Guest's unclaimed code-only solo out of the assembled source!
        const hostRunCmd = await host.requestPlaybackRun(
            'defaultTempo.sl',
            'Immediate',
        );
        expect(hostRunCmd.kind).toBe('run');
        if (hostRunCmd.kind === 'run') {
            expect(hostRunCmd.source).toContain('_bass: ');
            expect(hostRunCmd.source).not.toContain('s_bass: ');
            expect(hostRunCmd.source).toContain("$toggleBtn('en', true)");
        }

        // 3. Late-joining guest downloading an uncached asset for an already-
        //    playing patch reports local assetSync progress while transferring,
        //    and shows zero assetSync flicker once cached.
        await host.requestPlaybackRun('withAsset.sl', 'Immediate');
        await waitFor(() => guestPlaybacks.length === 4);

        const lateSyncEvents: Array<NonNullable<SessionSnapshot['assetSync']>> =
            [];
        const latePlaybacks: SessionPlaybackCommand[] = [];
        const lateGuest = new SessionManager({
            ...makeBridge(),
            cacheRoot: lateGuestCache,
            getCodeStyle: () => DEFAULT_STYLE,
            getHostWorkspaceRoot: () => null,
            listWorkspaceTree: async (root) => readWorkspaceTree(root).entries,
            onClockConfig: () => {},
            onControlApply: () => {},
            onCursor: () => {},
            onFileSaved: () => {},
            onPathDeleted: () => {},
            onPathRenamed: () => {},
            onPlaybackCommand: (cmd) => {
                latePlaybacks.push(cmd);
                if (cmd.kind === 'run') {
                    void lateGuest.ensureAssetsForSource(cmd.source);
                }
            },
            onStateChange: (snap) => {
                if (snap.assetSync) {
                    lateSyncEvents.push(snap.assetSync);
                }
            },
            onYjsUpdate: () => {},
        });
        cleanups.push(() => lateGuest.leaveSession());

        const lateJoin = lateGuest.joinSession({
            displayName: 'LateGuest',
            roomCode: hostSnap.roomCode!,
        });
        await waitFor(
            () => (host.getSnapshot().pendingJoinRequests?.length ?? 0) === 1,
        );
        host.approveJoinRequest(host.getSnapshot().pendingJoinRequests![0].id);
        await lateJoin;

        // Wait for lateGuest's local assetSync to download loop.wav and settle
        await waitFor(
            () =>
                latePlaybacks.length >= 1 &&
                lateSyncEvents.length > 0 &&
                !lateGuest.getSnapshot().assetSync,
        );
        expect(lateSyncEvents[0].bytesTotal).toBe(sampleBytes.byteLength);

        // Once cached on both guests, re-running withAsset.sl produces ZERO flicker!
        const beforeCount = lateSyncEvents.length;
        await host.requestPlaybackRun('withAsset.sl', 'Immediate');
        await waitFor(() => guestPlaybacks.length === 5);
        await waitFor(() => latePlaybacks.length >= 2);
        expect(lateSyncEvents.length).toBe(beforeCount);
    }, 30_000);

    it('gives a guest who rejoins its peer id, color and pending edits back', async () => {
        const testnet = await createTestnet(3);
        cleanups.push(() => testnet.destroy());
        process.env.MODULAR_SESSION_BOOTSTRAP = testnet.bootstrap
            .map((b) => `${b.host}:${b.port}`)
            .join(',');
        const tmpRoot = await fsp.mkdtemp(
            path.join(os.tmpdir(), 'shoreline-rejoin-test-'),
        );
        cleanups.push(() => fsp.rm(tmpRoot, { force: true, recursive: true }));
        const hostWorkspace = path.join(tmpRoot, 'host-ws');
        await fsp.mkdir(hostWorkspace, { recursive: true });
        await fsp.writeFile(
            path.join(hostWorkspace, 'song.sl'),
            "bass: $saw('c2')\nlead: $sine('e4')\n",
        );

        const manager = (cache: string, identity?: string) => {
            const m = new SessionManager({
                ...makeBridge(),
                cacheRoot: path.join(tmpRoot, cache),
                getCodeStyle: () => DEFAULT_STYLE,
                getHostWorkspaceRoot: () => (identity ? null : hostWorkspace),
                ...(identity ? { getInstallIdentity: () => identity } : {}),
                listWorkspaceTree: async (root) =>
                    readWorkspaceTree(root).entries,
                onClockConfig: () => {},
                onFileSaved: () => {},
                onPlaybackCommand: () => {},
                onStateChange: () => {},
                onYjsUpdate: () => {},
            });
            cleanups.push(() => m.leaveSession());
            return m;
        };
        const host = manager('host-cache');
        const { roomCode } = await host.hostSession({ displayName: 'Host' });
        const join = async (guest: SessionManager) => {
            const joined = guest.joinSession({
                displayName: 'Guest',
                roomCode: roomCode!,
            });
            await waitFor(
                () => (host.getSnapshot().pendingJoinRequests ?? []).length > 0,
            );
            host.approveJoinRequest(
                host.getSnapshot().pendingJoinRequests![0].id,
            );
            await joined;
            return guest.getSnapshot();
        };
        const colorOf = (snap: SessionSnapshot) =>
            snap.peers.find((p) => p.id === snap.selfId)?.color;
        const ownersSeenBy = (m: SessionManager) =>
            Object.values(m.getSnapshot().claims?.['song.sl'] ?? {}).map(
                (rec) => rec.peerId,
            );

        const guest = manager('guest-cache', 'install-a');
        const before = await join(guest);
        await host.openFile('song.sl');
        await host.requestPlaybackRun('song.sl', 'Immediate');
        await guest.commitControlIntent({
            action: { prop: 'solo', type: 'state', value: true },
            bufferPath: 'song.sl',
            codeOnly: true,
            kind: 'mixer',
            trackKey: 'bass',
        });
        await waitFor(() => ownersSeenBy(host).length === 1);
        expect(ownersSeenBy(host)).toEqual([before.selfId]);

        await guest.leaveSession();
        await waitFor(() => host.getSnapshot().peers.length === 1);
        expect(ownersSeenBy(host)).toEqual([before.selfId]);

        const other = await join(manager('other-cache', 'install-b'));
        expect(other.selfId).not.toBe(before.selfId);

        // The same install, its app started again.
        const again = manager('again-cache', 'install-a');
        const after = await join(again);
        expect(after.selfId).toBe(before.selfId);
        expect(colorOf(after)).toBe(colorOf(before));
        expect(ownersSeenBy(again)).toEqual([before.selfId]);

        // A rejoin while the host still holds the old connection replaces it.
        const twin = await join(manager('twin-cache', 'install-a'));
        expect(twin.selfId).toBe(before.selfId);
        await waitFor(() => !again.isConnected());
        expect(
            host.getSnapshot().peers.filter((p) => p.id === before.selfId),
        ).toHaveLength(1);
    }, 60_000);
});
