/**
 * A host already playing when it starts hosting keeps playing: the session
 * starts from the engine's patch at the bar it has reached, so a guest that
 * joins plays the same patch at the same bar, fetching its samples first.
 */
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SessionClockConfig } from '@modular/core';
import { codeStyleFromPrettier } from '@shoreline/lang';
import { resolvePrettierOptions } from '../../../shared/dsl/prettierOptions';
import type {
    HostSessionOptions,
    SemanticControlIntent,
    SessionPlaybackCommand,
    SessionSnapshot,
} from '../../../shared/sessionTypes';
import { createPlayingPatchReader } from '../../playingPatch';
import { SubmittedRuns } from '../../submittedRuns';
import { readWorkspaceTree } from '../../workspaceTree';
import { SessionManager } from '../sessionManager';
import type { PlayingPatch } from '../sessionTypesInternal';
import { submittedRun } from '../../__tests__/submittedRun';
import { makeBridge } from './sessionPeerDocs';

vi.mock('hyperswarm', async () => ({
    default: (await import('../../../renderer/session/__tests__/inMemorySwarm'))
        .InMemorySwarm,
}));
vi.mock('../localNetworkPermission', () => ({ askForLocalNetwork: () => {} }));

const STYLE = codeStyleFromPrettier(resolvePrettierOptions());
const ROOM = 'tide-5150-test';
/** What the engine plays: the editor has an unsaved edit since. */
const PLAYING = "s: $sampler('loop.wav', $`x ~ x ~`)\nbass: $saw('c2')\n";
const EDITED = "s: $sampler('loop.wav', $`x ~ x ~`)\nbass: $saw('e2')\n";
const SAMPLE = Buffer.alloc(48 * 1024, 0x42);

async function waitFor(predicate: () => boolean, what: string): Promise<void> {
    const start = performance.now();
    while (!predicate()) {
        if (performance.now() - start > 3_000) {
            throw new Error(`Timed out waiting for ${what}`);
        }
        await new Promise((r) => setTimeout(r, 2));
    }
}

interface Member {
    manager: SessionManager;
    clocks: Array<SessionClockConfig | null>;
    playbacks: SessionPlaybackCommand[];
    syncs: Array<NonNullable<SessionSnapshot['assetSync']>>;
}

let tmp: string;
const members: Member[] = [];

afterEach(async () => {
    for (const m of members.splice(0).reverse()) {
        await m.manager.leaveSession();
    }
    await fsp.rm(tmp, { force: true, recursive: true });
});

function playingPatch(overrides: Partial<PlayingPatch> = {}): PlayingPatch {
    return {
        atMs: Date.now(),
        bar: 7.25,
        denominator: 4,
        numerator: 3,
        source: PLAYING,
        sourceId: 'buffer-1',
        tempo: 90,
        ...overrides,
    };
}

function member(
    name: string,
    workspace: string | null,
    playing: () => PlayingPatch | null = () => null,
): Member {
    const clocks: Array<SessionClockConfig | null> = [];
    const playbacks: SessionPlaybackCommand[] = [];
    const syncs: Array<NonNullable<SessionSnapshot['assetSync']>> = [];
    const manager: SessionManager = new SessionManager({
        ...makeBridge(),
        cacheRoot: path.join(tmp, `${name}-cache`),
        getCodeStyle: () => STYLE,
        getHostWorkspaceRoot: () => workspace,
        getPlayingPatch: playing,
        listWorkspaceTree: async (root) => readWorkspaceTree(root).entries,
        onClockConfig: (config) => clocks.push(config),
        onFileSaved: () => {},
        // As the renderer does: a guest's run fetches its samples first.
        onPlaybackCommand: (cmd) => {
            playbacks.push(cmd);
            if (cmd.kind === 'run' && workspace === null) {
                void manager.ensureAssetsForSource(cmd.source);
            }
        },
        onStateChange: (snap) => {
            if (snap.assetSync) {
                syncs.push(snap.assetSync);
            }
        },
        onYjsUpdate: () => {},
    });
    const m = { clocks, manager, playbacks, syncs };
    members.push(m);
    return m;
}

async function admit(host: Member, name: string): Promise<Member> {
    const guest = member(name, null);
    const joined = guest.manager.joinSession({
        displayName: name,
        roomCode: ROOM,
    });
    await waitFor(
        () => (host.manager.getSnapshot().pendingJoinRequests?.length ?? 0) > 0,
        `${name}'s join request`,
    );
    host.manager.approveJoinRequest(
        host.manager.getSnapshot().pendingJoinRequests![0].id,
    );
    await joined;
    return guest;
}

/** Hosts a workspace holding `main.sl` (edited since it ran) and `loop.wav`. */
async function hostPlaying(
    playing: () => PlayingPatch | null,
    initialPlaying: HostSessionOptions['initialPlaying'],
): Promise<Member> {
    tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'sl-adopt-playing-'));
    const workspace = path.join(tmp, 'ws');
    await fsp.mkdir(workspace);
    await fsp.writeFile(path.join(workspace, 'main.sl'), PLAYING, 'utf8');
    await fsp.writeFile(path.join(workspace, 'loop.wav'), SAMPLE);
    const h = member('host', workspace, playing);
    await h.manager.hostSession({
        displayName: 'Host',
        initialBuffers: [
            { content: EDITED, path: 'main.sl', savedContent: PLAYING },
        ],
        initialOpenEditors: ['main.sl'],
        initialPlaying,
        roomCode: ROOM,
    });
    return h;
}

/** The bar `config` has reached at wall time `ms`. */
function barAt(config: SessionClockConfig, ms: number): number {
    const quartersPerBar = (config.numerator * 4) / config.denominator;
    return (
        config.originBar +
        ((ms - config.originMs) * config.tempo) / 60_000 / quartersPerBar
    );
}

describe('hosting while the engine plays', () => {
    it('hands a joining guest the playing patch at the bar the host has reached', async () => {
        const patch = playingPatch();
        const h = await hostPlaying(() => patch, {
            path: 'main.sl',
            sourceId: 'buffer-1',
        });

        // The host's clock carries on from the engine's own transport.
        const hostClock = h.clocks.at(-1)!;
        expect(hostClock).toMatchObject({
            denominator: 4,
            numerator: 3,
            tempo: 90,
        });
        expect(barAt(hostClock, patch.atMs)).toBeCloseTo(7.25, 9);
        expect(h.playbacks).toEqual([]);

        const guest = await admit(h, 'G');
        await waitFor(
            () => guest.playbacks.some((p) => p.kind === 'run'),
            "the guest's run",
        );
        const run = guest.playbacks.find((p) => p.kind === 'run');
        expect(run).toMatchObject({
            bufferPath: 'main.sl',
            kind: 'run',
            source: PLAYING,
            trigger: 'Immediate',
        });
        expect(run?.kind === 'run' && run.atBar).toBeCloseTo(7.25, 6);
        const now = Date.now();
        expect(barAt(guest.clocks.at(-1)!, now)).toBeCloseTo(
            barAt(hostClock, now),
            1,
        );

        // The sample the playing patch reads reaches the guest, which shows
        // its transfer while it runs.
        await waitFor(
            () =>
                guest.syncs.length > 0 &&
                !guest.manager.getSnapshot().assetSync,
            "the guest's sample sync",
        );
        expect(guest.syncs[0].bytesTotal).toBe(SAMPLE.byteLength);
    });

    it('starts from the update that waited for its bar as it began', async () => {
        let hasLanded = false;
        setTimeout(() => {
            hasLanded = true;
        }, 100);
        const h = await hostPlaying(
            () =>
                playingPatch(
                    hasLanded ? { source: EDITED } : { isChanging: true },
                ),
            { path: 'main.sl', sourceId: 'buffer-1' },
        );
        expect(h.manager.getSnapshot().claims?.['main.sl'] ?? {}).toEqual({});
        const guest = await admit(h, 'G');
        await waitFor(
            () =>
                guest.syncs.length > 0 &&
                !guest.manager.getSnapshot().assetSync,
            "the guest's sample sync",
        );
        expect(guest.playbacks[0]).toMatchObject({ source: EDITED });
    });

    it('holds what the host has yet to play as theirs from the start', async () => {
        const h = await hostPlaying(() => playingPatch(), {
            path: 'main.sl',
            sourceId: 'buffer-1',
        });
        const { claims, selfId } = h.manager.getSnapshot();
        expect(selfId).not.toBeNull();
        expect(claims).toMatchObject({
            'main.sl': { 'track:bass::saw.0': { peerId: selfId } },
        });
    });

    it('hands a joining guest the controls the host changed since its last run', async () => {
        const ran =
            "const cut = $slider('cut', 500, 100, 2000)\n" +
            "s: $sampler('loop.wav', $`x ~ x ~`)\n" +
            "bass: $saw('c2').lpf(cut)\n";
        const runs = new SubmittedRuns();
        runs.record('buffer-1', ran, submittedRun(), 1, true);
        const live = (intent: SemanticControlIntent) =>
            runs.applyLiveControl('buffer-1', intent, { style: STYLE }, 1, 0);
        live({
            action: { prop: 'mute', type: 'state', value: true },
            bufferPath: 'main.sl',
            kind: 'mixer',
            main: false,
            trackKey: 'bass',
        });
        live({
            bufferPath: 'main.sl',
            group: ['cut'],
            kind: 'slider',
            label: 'cut',
            value: 900,
        });
        const read = createPlayingPatchReader(
            {
                getTransportState: () =>
                    ({
                        bar: 2,
                        barPhase: 0,
                        bpm: 120,
                        isPlaying: true,
                        lastAppliedUpdateId: 1,
                        lastCancelledUpdateId: 0,
                        timeSigDenominator: 4,
                        timeSigNumerator: 4,
                    }) as ReturnType<
                        Parameters<
                            typeof createPlayingPatchReader
                        >[0]['getTransportState']
                    >,
                isStopped: () => false,
            },
            runs,
        );
        const h = await hostPlaying(read, {
            path: 'main.sl',
            sourceId: 'buffer-1',
        });
        const guest = await admit(h, 'G');
        await waitFor(
            () => guest.playbacks.some((p) => p.kind === 'run'),
            "the guest's run",
        );
        const run = guest.playbacks.find((p) => p.kind === 'run');
        const source = run?.kind === 'run' ? run.source : '';
        expect(source).toContain("$slider('cut', 900, 100, 2000)");
        expect(source).toMatch(/^_bass: /m);
        expect(source).not.toMatch(/^bass: /m);
    });

    it('keeps the transport running when the host runs the adopted buffer again', async () => {
        const h = await hostPlaying(() => playingPatch(), {
            path: 'main.sl',
            sourceId: 'buffer-1',
        });
        const adoptedClock = h.clocks.at(-1)!;
        const result = await h.manager.requestPlaybackRun(
            'main.sl',
            'Immediate',
        );
        expect(result.kind).toBe('run');
        const run = result.kind === 'run' ? result : null;
        expect(run?.source).toBe(EDITED);
        expect(run?.atBar).toBeUndefined();
        expect(run?.clock.restartEpoch).toBe(adoptedClock.restartEpoch);
        // The patch's own tempo takes over from the bar reached, without a jump.
        const now = Date.now();
        expect(
            barAt(
                {
                    ...run!.clock,
                    originMs: run!.clock.originHostMs,
                },
                now,
            ),
        ).toBeCloseTo(barAt(adoptedClock, now), 2);
    });

    it('starts a stopped session when the engine is stopped', async () => {
        const h = await hostPlaying(() => null, {
            path: 'main.sl',
            sourceId: 'buffer-1',
        });
        const guest = await admit(h, 'G');
        await new Promise((r) => setTimeout(r, 30));
        expect(guest.playbacks).toEqual([]);
        expect(barAt(h.clocks.at(-1)!, h.clocks.at(-1)!.originMs)).toBe(0);
    });

    it('adopts nothing when the engine plays another buffer than the renderer names', async () => {
        const h = await hostPlaying(
            () => playingPatch({ sourceId: 'buffer-2' }),
            {
                path: 'main.sl',
                sourceId: 'buffer-1',
            },
        );
        const guest = await admit(h, 'G');
        await new Promise((r) => setTimeout(r, 30));
        expect(guest.playbacks).toEqual([]);
    });
});
