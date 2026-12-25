/**
 * Guests download at the same time, each over their own connection: every
 * transfer is under way at once, and one that stalls holds back nobody else's.
 * Whoever cancels ends them all.
 */
import { randomBytes } from 'node:crypto';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import type { Duplex } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import type {
    SessionPlaybackCommand,
    SessionSnapshot,
} from '../../../shared/sessionTypes';
import { HostPeerRegistry } from '../hostPeers';
import type { SessionManager } from '../sessionManager';
import {
    letIn,
    member,
    startSession,
    withSessionWorkspace,
} from './sessionMembers';

vi.mock('hyperswarm', async () => ({
    default: (await import('../../../renderer/session/__tests__/inMemorySwarm'))
        .InMemorySwarm,
}));
vi.mock('../localNetworkPermission', () => ({ askForLocalNetwork: () => {} }));

const SAMPLE_BYTES = 2_000_000;
/** Lets a transfer start, and stops it well before its first sample is whole. */
const STALL_AFTER_BYTES = 600_000;
const SONG =
    "a: $sampler('shared.wav', $`x`)\nb: $sampler('other.wav', $`x`)\n";
/** Another patch, which only the late joiner fetches samples for. */
const LATE_SONG = "c: $sampler('late.wav', $`x`)\n";

const workspace = withSessionWorkspace({
    'late.wav': randomBytes(SAMPLE_BYTES),
    'other.wav': randomBytes(SAMPLE_BYTES),
    'shared.wav': randomBytes(SAMPLE_BYTES),
    'song.sl': SONG,
});

const accepted = vi.spyOn(HostPeerRegistry.prototype, 'handleConnection');

/** Waits as long as a slow machine takes to encrypt and save the samples. */
const eventually = (check: () => void | Promise<void>) =>
    vi.waitFor(check, 10_000);

/** An app that keeps every run and stop it is told to play and every state it is in. */
const player = () => ({
    onPlaybackCommand: vi.fn<(command: SessionPlaybackCommand) => void>(),
    onStateChange: vi.fn<(snapshot: SessionSnapshot) => void>(),
});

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
async function admitAll(
    host: { manager: SessionManager },
    names: readonly string[],
) {
    const firstSocket = accepted.mock.calls.length;
    const guests = names.map((name) => member(name, player()));
    await letIn(host, guests);
    return guests.map((guest, i) => ({
        ...guest,
        link: linkOf(accepted.mock.calls[firstSocket + i][0]),
    }));
}

/** Everyone's transfer in `snapshot`, by name. */
function transfersIn({ assetSync, peers }: SessionSnapshot) {
    return Object.fromEntries(
        (assetSync?.peers ?? []).map((p) => [
            peers.find(({ id }) => id === p.peerId)?.name,
            p.done
                ? 'ready'
                : p.bytesDone > 0 && p.bytesDone < p.bytesTotal
                  ? 'partway'
                  : p.bytesDone,
        ]),
    );
}

/** Everyone's transfer as `peer` sees it now. */
const transfers = ({ manager }: { manager: SessionManager }) =>
    transfersIn(manager.getSnapshot());

/** What is in the blob cache of the guest called `name`, whole or partway. */
const cachedBlobs = (name: string) =>
    fsp.readdir(path.join(workspace(), '..', `${name}-cache`, 'blobs'));

describe('several guests missing samples', () => {
    it('download at once, and a stalled one holds back only the update', async () => {
        const host = await startSession(player());
        const guests = await admitAll(host, ['Alex', 'Sam', 'Kai']);
        const [alex, sam, kai] = guests;
        // Sam has one of the two samples already, so the guests miss
        // different files as well as the same one.
        await sam.manager.ensureAssetPath('shared.wav');

        for (const { link } of guests) {
            link.stallSoon();
        }
        const run = host.manager.requestPlaybackRun('song.sl', 'Immediate');
        await eventually(() =>
            expect(transfers(host)).toEqual({
                Alex: 'partway',
                Kai: 'partway',
                Sam: 'partway',
            }),
        );

        sam.link.resume();
        await eventually(() =>
            expect(transfers(host)).toEqual({
                Alex: 'partway',
                Kai: 'partway',
                Sam: 'ready',
            }),
        );
        alex.link.resume();
        await eventually(() =>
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
        const lateDownload = late.manager.ensureAssetsForSource(LATE_SONG);
        await eventually(() =>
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
        expect(host.onPlaybackCommand).not.toHaveBeenCalled();
        kai.link.resume();
        expect((await run).kind).toBe('run');
        await eventually(() => {
            for (const { onPlaybackCommand } of guests) {
                expect(onPlaybackCommand).toHaveBeenCalledOnce();
            }
        });
    });

    it('shows a late joiner the transfers under way from the start, and what it fetches by itself beside them', async () => {
        const host = await startSession(player());
        const [alex] = await admitAll(host, ['Alex']);
        alex.link.stallSoon();
        const run = host.manager.requestPlaybackRun('song.sl', 'Immediate');
        await eventually(() =>
            expect(transfers(host)).toEqual({ Alex: 'partway' }),
        );

        const [late] = await admitAll(host, ['Late']);
        const [joined] = late.onStateChange.mock.calls
            .map(([snapshot]) => snapshot)
            .filter(({ status }) => status === 'connected');
        expect(transfersIn(joined)).toEqual({ Alex: 'partway' });
        late.link.stallSoon();
        const fetched = late.manager.ensureAssetPath('late.wav');
        await eventually(() =>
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

    it('shows a late joiner one row for all it is still fetching when the update lands', async () => {
        const host = await startSession(player());
        const [late] = await admitAll(host, ['Late']);
        late.link.stallSoon();
        const catchUp = late.manager.ensureAssetsForSource(LATE_SONG);
        await eventually(() =>
            expect(transfers(late)).toEqual({ Late: 'partway' }),
        );

        const landed = late.manager.ensureAssetsForSource(SONG);
        expect(transfers(late)).toEqual({ Late: 'partway' });
        expect(late.manager.getSnapshot().assetSync?.peers).toMatchObject([
            { bytesTotal: 3 * SAMPLE_BYTES },
        ]);

        late.link.resume();
        await Promise.all([catchUp, landed]);
        expect(late.onStateChange.mock.lastCall?.[0].assetSync).toBeNull();
    });

    it('all stop when a late joiner cancels, though it only fetches files of its own', async () => {
        const host = await startSession(player());
        const guests = await admitAll(host, ['Alex', 'Kai']);
        for (const { link } of guests) {
            link.stallSoon();
        }
        const run = host.manager.requestPlaybackRun('song.sl', 'Immediate');
        await eventually(() =>
            expect(transfers(host)).toEqual({
                Alex: 'partway',
                Kai: 'partway',
            }),
        );
        const [late] = await admitAll(host, ['Late']);
        late.link.stallSoon();
        const ownFetch = late.manager.ensureAssetPath('late.wav');
        void ownFetch.catch(() => {});
        await eventually(() =>
            expect(transfers(late)).toEqual({
                Alex: 'partway',
                Kai: 'partway',
                Late: 'partway',
            }),
        );

        const cancelled = late.manager.cancelAssetSync();
        expect(await run).toEqual({ kind: 'cancelled' });
        for (const { link } of [...guests, late]) {
            link.resume();
        }
        expect(await cancelled).toBe(true);
        for (const { manager, name } of guests) {
            await eventually(async () => {
                expect(manager.getSnapshot().assetSync).toBeNull();
                expect(await cachedBlobs(name)).toEqual([]);
            });
        }
        expect(host.manager.getSnapshot().assetSync).toBeNull();
        expect(host.onPlaybackCommand).not.toHaveBeenCalled();
        await eventually(() => {
            expect(transfers(late)).not.toHaveProperty('Alex');
            expect(transfers(late)).not.toHaveProperty('Kai');
        });
        await ownFetch.catch(() => {});
    });
});
