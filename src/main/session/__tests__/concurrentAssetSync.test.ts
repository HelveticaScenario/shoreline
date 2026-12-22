/**
 * Guests download at the same time, each over their own connection: every
 * transfer is under way at once, and one that stalls holds back nobody else's.
 */
import { randomBytes } from 'node:crypto';
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Duplex } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionPlaybackCommand } from '../../../shared/sessionTypes';
import { readWorkspaceTree } from '../../workspaceTree';
import { HostPeerRegistry } from '../hostPeers';
import { PROGRESS_INTERVAL_MS } from '../progressThrottle';
import { SessionManager } from '../sessionManager';
import { makeBridge } from './sessionPeerDocs';

vi.mock('hyperswarm', async () => ({
    default: (await import('../../../renderer/session/__tests__/inMemorySwarm'))
        .InMemorySwarm,
}));
vi.mock('../localNetworkPermission', () => ({ askForLocalNetwork: () => {} }));

const ROOM = 'tide-7272-test';
const SAMPLE_BYTES = 2_000_000;
/** Lets a transfer start, and stops it well before its first sample is whole. */
const STALL_AFTER_BYTES = 600_000;
const SONG =
    "a: $sampler('shared.wav', $`x`)\nb: $sampler('other.wav', $`x`)\n";

let tmp: string;
const cleanups: Array<() => Promise<unknown>> = [];
const accepted = vi.spyOn(HostPeerRegistry.prototype, 'handleConnection');

beforeEach(async () => {
    accepted.mockClear();
    tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'sl-concurrent-sync-'));
    const ws = path.join(tmp, 'ws');
    await fsp.mkdir(ws);
    await fsp.writeFile(path.join(ws, 'song.sl'), SONG, 'utf8');
    for (const name of ['shared.wav', 'other.wav', 'late.wav']) {
        await fsp.writeFile(path.join(ws, name), randomBytes(SAMPLE_BYTES));
    }
});

afterEach(async () => {
    while (cleanups.length > 0) {
        await cleanups.pop()!();
    }
    await fsp.rm(tmp, { force: true, recursive: true });
});

function member(name: string, workspace: string | null) {
    const playbacks: SessionPlaybackCommand[] = [];
    const manager = new SessionManager(
        makeBridge({
            cacheRoot: path.join(tmp, `${name}-cache`),
            getHostWorkspaceRoot: () => workspace,
            listWorkspaceTree: async (root) => readWorkspaceTree(root).entries,
            onPlaybackCommand: (cmd) => playbacks.push(cmd),
        }),
    );
    cleanups.push(() => manager.leaveSession());
    return { manager, playbacks };
}

type Member = ReturnType<typeof member>;

/** The host's end of one guest's connection. */
interface Link {
    /** Stops carrying the host's bytes once `STALL_AFTER_BYTES` more have gone. */
    stallSoon: () => void;
    resume: () => void;
}

function linkOf(socket: Duplex): Link {
    const { rawStream } = socket as Duplex & { rawStream: Duplex };
    let onData: ((chunk: Buffer) => void) | null = null;
    const stopCounting = () => {
        if (onData) {
            rawStream.off('data', onData);
            onData = null;
        }
    };
    return {
        resume: () => {
            stopCounting();
            rawStream.resume();
        },
        stallSoon: () => {
            let carried = 0;
            onData = (chunk) => {
                carried += chunk.byteLength;
                if (carried >= STALL_AFTER_BYTES) {
                    rawStream.pause();
                }
            };
            rawStream.on('data', onData);
        },
    };
}

/** Lets everyone in `names` join, all asking at once. */
async function admitAll(host: Member, names: readonly string[]) {
    const firstSocket = accepted.mock.calls.length;
    const guests = names.map((name) => member(name, null));
    const joins = guests.map(({ manager }, i) =>
        manager.joinSession({ displayName: names[i], roomCode: ROOM }),
    );
    await vi.waitFor(() =>
        expect(host.manager.getSnapshot().pendingJoinRequests).toHaveLength(
            names.length,
        ),
    );
    for (const { id } of host.manager.getSnapshot().pendingJoinRequests!) {
        host.manager.approveJoinRequest(id);
    }
    await Promise.all(joins);
    return guests.map((guest, i) => ({
        ...guest,
        link: linkOf(accepted.mock.calls[firstSocket + i][0]),
        name: names[i],
    }));
}

/** Everyone's transfer as `peer` sees it, by name. */
function transfers(peer: Member) {
    return Object.fromEntries(
        (peer.manager.getSnapshot().assetSync?.peers ?? []).map((p) => [
            p.name,
            p.done
                ? 'ready'
                : p.bytesDone > 0 && p.bytesDone < p.bytesTotal
                  ? 'partway'
                  : p.bytesDone,
        ]),
    );
}

describe('several guests missing samples', () => {
    it('download at once, and a stalled one holds back only the update', async () => {
        const host = member('host', path.join(tmp, 'ws'));
        await host.manager.hostSession({ displayName: 'Host', roomCode: ROOM });
        const guests = await admitAll(host, ['Alex', 'Sam', 'Kai']);
        const [alex, sam, kai] = guests;
        // Sam has one of the two samples already, so the guests miss
        // different files as well as the same one.
        await sam.manager.ensureAssetPath('shared.wav');

        for (const { link } of guests) {
            link.stallSoon();
        }
        const run = host.manager.requestPlaybackRun('song.sl', 'Immediate');
        await vi.waitFor(() =>
            expect(transfers(host)).toEqual({
                Alex: 'partway',
                Kai: 'partway',
                Sam: 'partway',
            }),
        );

        sam.link.resume();
        await vi.waitFor(() =>
            expect(transfers(host)).toEqual({
                Alex: 'partway',
                Kai: 'partway',
                Sam: 'ready',
            }),
        );
        alex.link.resume();
        await vi.waitFor(() =>
            expect(transfers(host)).toEqual({
                Alex: 'ready',
                Kai: 'partway',
                Sam: 'ready',
            }),
        );

        // Someone who joins meanwhile downloads what is playing for them, and
        // sees their own transfer beside the others'.
        const [late] = await admitAll(host, ['Late']);
        late.link.stallSoon();
        const lateDownload = late.manager.ensureAssetsForSource(
            "c: $sampler('late.wav', $`x`)\n",
        );
        await vi.waitFor(() =>
            expect(transfers(late)).toEqual({
                Alex: 'ready',
                Kai: 'partway',
                Late: 'partway',
                Sam: 'ready',
            }),
        );
        late.link.resume();
        await lateDownload;

        expect(transfers(host).Kai).toBe('partway');
        expect(host.playbacks).toEqual([]);
        kai.link.resume();
        expect((await run).kind).toBe('run');
        await vi.waitFor(() => {
            for (const { playbacks } of guests) {
                expect(playbacks).toHaveLength(1);
            }
        });
    });

    it('shows a file a late joiner fetches by itself beside the transfers under way', async () => {
        const host = member('host', path.join(tmp, 'ws'));
        await host.manager.hostSession({ displayName: 'Host', roomCode: ROOM });
        const [alex] = await admitAll(host, ['Alex']);
        alex.link.stallSoon();
        const run = host.manager.requestPlaybackRun('song.sl', 'Immediate');
        await vi.waitFor(() =>
            expect(transfers(host)).toEqual({ Alex: 'partway' }),
        );
        // Long enough that no progress report is still on its way to Late.
        await new Promise((r) => setTimeout(r, PROGRESS_INTERVAL_MS * 3));

        const [late] = await admitAll(host, ['Late']);
        await vi.waitFor(() =>
            expect(transfers(late)).toEqual({ Alex: 'partway' }),
        );
        late.link.stallSoon();
        const fetched = late.manager.ensureAssetPath('late.wav');
        await vi.waitFor(() =>
            expect(transfers(late)).toEqual({
                Alex: 'partway',
                Late: 'partway',
            }),
        );

        late.link.resume();
        expect(await fetched).not.toBeNull();
        alex.link.resume();
        expect((await run).kind).toBe('run');
    });
});
