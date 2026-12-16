import { createHash } from 'node:crypto';
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { codeStyleFromPrettier, parseShoreline } from '@shoreline/lang';
import { resolvePrettierOptions } from '../../../shared/dsl/prettierOptions';
import type {
    SessionPlaybackCommand,
    SessionSnapshot,
    SessionTextDeltaEvent,
} from '../../../shared/sessionTypes';
import { readWorkspaceTree } from '../../workspaceTree';
import { SessionManager } from '../sessionManager';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const createTestnet = require('hyperdht/testnet') as (
    size?: number,
) => Promise<{
    bootstrap: Array<{ host: string; port: number }>;
    destroy: () => Promise<void>;
}>;

const DEFAULT_STYLE = codeStyleFromPrettier(resolvePrettierOptions());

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

describe('SessionManager P2P integration (Hyperswarm testnet)', () => {
    const cleanups: Array<() => Promise<void>> = [];

    afterEach(async () => {
        delete process.env.MODULAR_SESSION_BOOTSTRAP;
        while (cleanups.length > 0) {
            await cleanups.pop()!().catch(() => {});
        }
    });

    it('syncs workspace files, Yjs edits, on-demand SHA-256 assets, playback, and concurrent control commits', async () => {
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
        const guestCache = path.join(tmpRoot, 'guest-cache');
        await fsp.mkdir(path.join(hostWorkspace, 'wavs'), { recursive: true });

        const initialPatch = [
            "const cutoff = $slider('Cutoff', 1.0, 0, 5)",
            "const kick = $sampler('/wavs/kick.wav')",
            "bass: $saw('c2')",
        ].join('\n');
        await fsp.writeFile(
            path.join(hostWorkspace, 'main.sl'),
            initialPatch,
            'utf8',
        );
        const wavBytes = Buffer.from('RIFF-fake-wav-payload-1234567890');
        await fsp.writeFile(
            path.join(hostWorkspace, 'wavs', 'kick.wav'),
            wavBytes,
        );

        const hostEvents = {
            deltas: [] as SessionTextDeltaEvent[],
            playbacks: [] as SessionPlaybackCommand[],
            saved: [] as string[],
            states: [] as SessionSnapshot[],
        };
        const guestEvents = {
            deltas: [] as SessionTextDeltaEvent[],
            playbacks: [] as SessionPlaybackCommand[],
            saved: [] as string[],
            states: [] as SessionSnapshot[],
        };

        const host = new SessionManager({
            cacheRoot: hostCache,
            getCodeStyle: () => DEFAULT_STYLE,
            getHostWorkspaceRoot: () => hostWorkspace,
            listWorkspaceTree: async (root) => readWorkspaceTree(root).entries,
            onClockConfig: () => {},
            onFileSaved: (fp) => hostEvents.saved.push(fp),
            onPlaybackCommand: (cmd) => hostEvents.playbacks.push(cmd),
            onStateChange: (s) => hostEvents.states.push(s),
            onTextDelta: (e) => hostEvents.deltas.push(e),
        });
        const guest = new SessionManager({
            cacheRoot: guestCache,
            getCodeStyle: () => DEFAULT_STYLE,
            getHostWorkspaceRoot: () => null,
            listWorkspaceTree: async (root) => readWorkspaceTree(root).entries,
            onClockConfig: () => {},
            onFileSaved: (fp) => guestEvents.saved.push(fp),
            onPlaybackCommand: (cmd) => guestEvents.playbacks.push(cmd),
            onStateChange: (s) => guestEvents.states.push(s),
            onTextDelta: (e) => guestEvents.deltas.push(e),
        });
        cleanups.push(() => guest.leaveSession());
        cleanups.push(() => host.leaveSession());

        const hostSnap = await host.hostSession({
            displayName: 'Alice',
            roomCode: 'reef-1234-test',
        });
        expect(hostSnap.status).toBe('connected');
        expect(hostSnap.role).toBe('host');

        const guestSnap = await guest.joinSession({
            displayName: 'Bob',
            roomCode: 'reef-1234-test',
        });
        expect(guestSnap.status).toBe('connected');
        expect(guestSnap.role).toBe('guest');
        expect(guestSnap.peers).toHaveLength(2);

        // 1. Guest opens main.sl from host
        const opened = await guest.openFile('main.sl');
        expect(opened.content).toBe(initialPatch);

        // 2. Concurrent control commits from BOTH host and guest at the same instant
        const [r1, r2, r3, r4] = await Promise.all([
            host.commitControlIntent({
                bufferPath: 'main.sl',
                group: [],
                kind: 'slider',
                label: 'Cutoff',
                value: 3.25,
            }),
            guest.commitControlIntent({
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
            guest.commitControlIntent({
                action: { state: { mute: true, solo: false }, type: 'state' },
                bufferPath: 'main.sl',
                kind: 'mixer',
                trackKey: 'bass',
            }),
        ]);
        expect([r1.applied, r2.applied, r3.applied, r4.applied]).toEqual([
            true,
            true,
            true,
            true,
        ]);

        await waitFor(
            () =>
                guest.getDocContent('main.sl') ===
                    host.getDocContent('main.sl') &&
                (guest.getDocContent('main.sl')?.includes('_bass:') ?? false),
        );

        const syncedCode = guest.getDocContent('main.sl')!;
        expect(syncedCode).toBe(host.getDocContent('main.sl'));
        expect(syncedCode).toContain(
            "const cutoff = $slider('Cutoff', 3.25, 0, 5)",
        );
        expect(syncedCode).toContain('gain: 4.1');
        expect(syncedCode).toContain('pan: -0.4');
        expect(syncedCode).toContain('_bass:');
        const strict = parseShoreline(syncedCode, {
            cache: false,
            recover: false,
        });
        expect(strict.broken).toHaveLength(0);

        // 3. Guest triggers Save -> Host writes synced content to disk
        await guest.saveFile('main.sl');
        const onDisk = await fsp.readFile(
            path.join(hostWorkspace, 'main.sl'),
            'utf8',
        );
        expect(onDisk).toBe(syncedCode);

        // 4. On-demand SHA-256 asset streaming & caching on Guest
        await guest.ensureAssetsForSource(syncedCode);
        const expectedHash = createHash('sha256')
            .update(wavBytes)
            .digest('hex');
        const cachedBlob = await fsp.readFile(
            path.join(guestCache, 'blobs', expectedHash),
        );
        expect(Buffer.compare(cachedBlob, wavBytes)).toBe(0);
        const mirroredWav = await fsp.readFile(
            path.join(guest.getSessionWorkspaceRoot()!, 'wavs', 'kick.wav'),
        );
        expect(Buffer.compare(mirroredWav, wavBytes)).toBe(0);

        // 5. Guest triggers Play/Run and Stop -> both Host and Guest receive synced commands
        await guest.requestPlaybackRun('main.sl', 'Immediate');
        await waitFor(
            () =>
                hostEvents.playbacks.length >= 1 &&
                guestEvents.playbacks.length >= 1,
        );
        expect(hostEvents.playbacks[0].kind).toBe('run');
        expect(guestEvents.playbacks[0].kind).toBe('run');
        if (
            hostEvents.playbacks[0].kind === 'run' &&
            guestEvents.playbacks[0].kind === 'run'
        ) {
            expect(guestEvents.playbacks[0].atBar).toBe(
                hostEvents.playbacks[0].atBar,
            );
            expect(guestEvents.playbacks[0].source).toBe(syncedCode);
        }

        await host.requestPlaybackStop();
        await waitFor(
            () =>
                hostEvents.playbacks.length >= 2 &&
                guestEvents.playbacks.length >= 2,
        );
        expect(guestEvents.playbacks[1].kind).toBe('stop');
    }, 25_000);
});
