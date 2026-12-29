// @vitest-environment jsdom

/**
 * Every control a peer moves plays and shows on the other peer as it moves,
 * not only once it lands in the shared doc: sliders and mixer faders during
 * the drag, toggles and momentary buttons on press and release, and mute, solo
 * and blend on click. A momentary button held by a peer that leaves is released.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('hyperswarm', async () => ({
    default: (await import('./inMemorySwarm')).InMemorySwarm,
}));
vi.mock('../../../main/session/localNetworkPermission', () => ({
    askForLocalNetwork: () => {},
}));
vi.mock('../../components/monaco/languageServer/formatStatement', () => ({
    requestStatementFormat: vi.fn(async () => null),
}));

import type { ButtonDefinition } from '../../../shared/dsl/buttonTypes';
import type { SliderDefinition } from '../../../shared/dsl/sliderTypes';
import { mixerControlLockId } from '../../../shared/controlLockIds';
import { videoTrack } from '../../../shared/video/__tests__/stripState';
import { VIDEO_MAIN_KEY } from '../../../shared/video/videoMix';
import { startSession } from './sessionFixture';
import { waitFor, type Peer } from './sessionPeers';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false });

const MAIN = [
    "const cutoff = $slider('cutoff', 1, 0, 5)",
    "const hit = $btn('hit')",
    "const drone = $toggleBtn('drone', false)",
    "bass: $saw('c2').lpf(cutoff).mul(hit).mul(drone)",
    'trail$1: $v.src(1)',
    '',
].join('\n');

const CUTOFF: SliderDefinition = {
    group: ['cutoff'],
    label: 'cutoff',
    max: 5,
    min: 0,
    moduleId: 'cutoff-sig',
    unit: 'number',
    value: 1,
} as SliderDefinition;
const HIT: ButtonDefinition = {
    group: ['hit'],
    label: 'hit',
    mode: 'gate',
    moduleId: 'hit-sig',
    value: false,
};
const DRONE: ButtonDefinition = {
    group: ['drone'],
    label: 'drone',
    mode: 'toggle',
    moduleId: 'drone-sig',
    value: false,
};

let cleanup: (() => Promise<void>) | null = null;
afterEach(async () => {
    await cleanup?.();
    cleanup = null;
});

/** Host and guest in a session, both running `main.sl` with its mixer shown. */
async function running(): Promise<{ host: Peer; guest: Peer }> {
    const peers = await startSession({ 'main.sl': MAIN }, 'main.sl');
    cleanup = peers.dispose;
    for (const peer of [peers.host, peers.guest]) {
        peer.runControls('main.sl', [CUTOFF], [HIT, DRONE]);
        peer.showMixerTrack('main.sl', 'bass');
    }
    return peers;
}

/** The volts `peer`'s engine last set on module `moduleId`. */
function volts(peer: Peer, moduleId: string): number | undefined {
    const ops = peer.engine.lastOps(moduleId) as
        { path: string[]; value: number }[] | undefined;
    return ops?.find((op) => op.path[0] === 'value')?.value;
}

async function buttonAt(peer: Peer, label: string): Promise<number> {
    const find = () =>
        peer.ui.controls.views.buttons.find(
            (b) => b.label === label && b.moduleId !== null,
        );
    await waitFor(() => find() !== undefined, `button ${label}`);
    return find()!.callStart;
}

const liveValue = (peer: Peer, label: string) =>
    peer.ui.controls.views.buttons.find((b) => b.label === label)?.liveValue;

describe('controls in a session reach every peer live', () => {
    it("plays a slider drag on the other peer's engine before release", async () => {
        const { host, guest } = await running();
        const slider = () =>
            guest.ui.controls.views.sliders.find((s) => s.moduleId !== null);
        await waitFor(() => slider() !== undefined, 'the slider binds');
        const at = slider()!.callStart;
        guest.run(() => {
            guest.ui.actions.setSliderLock(at, true);
            guest.ui.actions.changeSlider(at, 3, 'move');
        });
        await waitFor(
            () => volts(host, CUTOFF.moduleId) === 3,
            "the drag on the host's engine",
        );
        expect(
            host.engine.ui?.sliderDefs.find((s) => s.label === 'cutoff')?.value,
        ).toBe(3);
        guest.run(() => {
            guest.ui.actions.changeSlider(at, 4, 'commit');
            guest.ui.actions.setSliderLock(at, false);
        });
        await waitFor(
            () => volts(host, CUTOFF.moduleId) === 4,
            'the release value on the host',
        );
    });

    it('presses and releases a momentary button on the other peer', async () => {
        const { host, guest } = await running();
        const at = await buttonAt(guest, 'hit');
        guest.run(() => guest.ui.actions.changeButton(at, true));
        await waitFor(
            () =>
                volts(host, HIT.moduleId) === 5 &&
                liveValue(host, 'hit') === true,
            'the press on the host',
        );
        guest.run(() => guest.ui.actions.changeButton(at, false));
        await waitFor(
            () =>
                volts(host, HIT.moduleId) === 0 &&
                liveValue(host, 'hit') === false,
            'the release on the host',
        );
    });

    it('releases a momentary button held by a peer that leaves', async () => {
        const { host, guest } = await running();
        const at = await buttonAt(guest, 'hit');
        guest.run(() => guest.ui.actions.changeButton(at, true));
        await waitFor(
            () => volts(host, HIT.moduleId) === 5,
            'the press on the host',
        );
        await guest.run(() => guest.ui.session.leave());
        await waitFor(
            () =>
                volts(host, HIT.moduleId) === 0 &&
                liveValue(host, 'hit') === false,
            'the release on the host',
        );
    });

    it('flips a toggle on the other peer at once', async () => {
        const { host, guest } = await running();
        const at = await buttonAt(host, 'drone');
        host.run(() => host.ui.actions.changeButton(at, true));
        await waitFor(
            () => volts(guest, DRONE.moduleId) === 5,
            "the toggle on the guest's engine",
        );
        await waitFor(
            () =>
                guest.text('main.sl') ===
                MAIN.replace("'drone', false", "'drone', true"),
            "the toggle in the guest's code",
        );
    });

    it('mutes and solos a track on the other peer at once, both ways', async () => {
        const { host, guest } = await running();
        const shown = (peer: Peer) => peer.mixer.store.output('bass');
        guest.run(() => guest.mixer.tracks.toggle('bass', 'mute', false));
        await waitFor(
            () =>
                shown(host)?.mute === true &&
                host.engine.muteSolo.get('bass')?.mute === true,
            'the mute on the host',
        );
        await waitFor(
            () => host.mixer.store.getSnapshot().gates.get('bass') === false,
            "the host's gates",
        );

        host.run(() => host.mixer.tracks.toggle('bass', 'solo', false));
        await waitFor(
            () =>
                shown(guest)?.solo === true &&
                guest.engine.muteSolo.get('bass')?.solo === true,
            'the solo on the guest',
        );
        host.run(() => host.mixer.tracks.toggle('bass', 'mute', false));
        await waitFor(
            () =>
                shown(guest)?.mute === false &&
                guest.engine.muteSolo.get('bass')?.mute === false,
            'the unmute on the guest',
        );
    });

    it('solos a picture on the other peer at once, in its engine and its code', async () => {
        const { host, guest } = await running();
        for (const peer of [host, guest]) {
            peer.showVideoTrack('main.sl', 'trail', 1);
        }
        guest.run(() => guest.mixer.tracks.toggle('trail', 'solo', false));
        await waitFor(
            () =>
                host.mixer.store.strip('trail')?.solo === true &&
                host.engine.muteSolo.get('trail')?.solo === true,
            'the solo on the host',
        );
        await waitFor(
            () => host.mixer.store.getSnapshot().gates.get('trail') === true,
            "the host's gates",
        );
        const soloed = MAIN.replace('trail$1', 'S_trail$1');
        await waitFor(
            () =>
                host.text('main.sl') === soloed &&
                guest.text('main.sl') === soloed,
            'the solo in the code of both',
        );
    });

    /** Both peers show the mixer of the picture `trail`. */
    const withPictures = async () => {
        const peers = await running();
        for (const peer of [peers.host, peers.guest]) {
            peer.showVideoTrack('main.sl', 'trail', 1);
        }
        return peers;
    };
    const opacity = (peer: Peer, key = 'trail') =>
        peer.mixer.store.videoStrip(key)?.levels.opacity;
    /** Waits until both peers have `text` in their editors. */
    const bothRead = ({ guest, host }: Record<string, Peer>, text: string) =>
        waitFor(
            () => [host, guest].every((peer) => peer.text('main.sl') === text),
            `both to read ${text}`,
        );
    const withOptions = (options: string) =>
        MAIN.replace('$v.src(1)', `$v.src(1).track({ ${options} })`);

    it("moves a picture's fader on the other peer during the drag, and locks it there", async () => {
        const { host, guest } = await withPictures();
        const lock = mixerControlLockId('trail', 'opacity');
        const isLocked = () =>
            host.snapshot().controlLocks?.['main.sl']?.[lock] !== undefined;
        guest.run(() => {
            guest.mixer.edits.setControlLock('trail', 'opacity', true);
            guest.mixer.video.change('trail', 'opacity', 0.5, false);
        });
        await waitFor(() => opacity(host) === 0.5, 'the drag on the host');
        expect(host.engine.videoMoves).toEqual([
            {
                edit: { levels: { opacity: 0.5 } },
                key: 'trail',
                rampSeconds: 0.08,
            },
        ]);
        await waitFor(isLocked, "the lock in the host's mixer");
        guest.run(() =>
            guest.mixer.video.commit('trail', 'opacity', 0.25, false),
        );
        await bothRead({ guest, host }, withOptions('opacity: 0.25'));
        await waitFor(() => opacity(host) === 0.25, 'the release on the host');
        await waitFor(() => !isLocked(), 'the lock to go');
    });

    it('fades the finished screen on the other peer', async () => {
        const { host, guest } = await withPictures();
        host.run(() =>
            host.mixer.video.commit(VIDEO_MAIN_KEY, 'opacity', 0.5, false),
        );
        await waitFor(
            () => opacity(guest, VIDEO_MAIN_KEY) === 0.5,
            'the fade on the guest',
        );
        expect(guest.engine.videoMoves.at(-1)?.key).toBeNull();
        await bothRead({ guest, host }, `${MAIN}$v.setMainOpacity(0.5)\n`);
    });

    it('blends a picture on the other peer at once, and both ways', async () => {
        const { host, guest } = await withPictures();
        const blend = (peer: Peer) =>
            peer.mixer.store.videoStrip('trail')?.blend;
        guest.run(() => guest.mixer.video.setBlend('trail', 'screen', false));
        await waitFor(() => blend(host) === 'screen', 'the blend on the host');
        await bothRead({ guest, host }, withOptions("blend: 'screen'"));
        host.run(() => host.mixer.video.setBlend('trail', 'normal', false));
        await waitFor(
            () => blend(guest) === 'normal',
            'the plain blend on the guest',
        );
        await bothRead({ guest, host }, MAIN);
    });

    it("lets a peer solo a track in a group while the other moves the group's fader", async () => {
        const source = [
            'dot$shapes: $v.shape(0.1)',
            'shapes: $v.group((mix) => mix.bloom())',
            '',
        ].join('\n');
        const peers = await startSession({ 'main.sl': source }, 'main.sl');
        cleanup = peers.dispose;
        const { host, guest } = peers;
        for (const peer of [host, guest]) {
            peer.showStrips(
                'main.sl',
                [],
                [
                    videoTrack('dot', { group: 'shapes' }),
                    videoTrack('shapes', { isGroup: true }),
                ],
            );
        }
        guest.run(() => {
            guest.mixer.edits.setControlLock('shapes', 'opacity', true);
            guest.mixer.video.change('shapes', 'opacity', 0.75, false);
        });
        await waitFor(() => opacity(host, 'shapes') === 0.75, 'the drag');
        host.run(() => host.mixer.tracks.toggle('dot', 'solo', false));
        await waitFor(
            () => guest.mixer.store.strip('dot')?.solo === true,
            'the solo on the guest',
        );
        guest.run(() =>
            guest.mixer.video.commit('shapes', 'opacity', 0.5, false),
        );
        await bothRead(
            { guest, host },
            [
                'S_dot$shapes: $v.shape(0.1)',
                'shapes: $v.group((mix) => mix.bloom()).track({ opacity: 0.5 })',
                '',
            ].join('\n'),
        );
        expect(opacity(host, 'shapes')).toBe(0.5);
    });

    it.each([true, false])(
        "writes a peer's move after the other's took the last option out (code-only: %s)",
        async (codeOnly) => {
            const faded = withOptions('opacity: 0.5');
            const peers = await startSession({ 'main.sl': faded }, 'main.sl');
            cleanup = peers.dispose;
            const { host, guest } = peers;
            for (const peer of [host, guest]) {
                peer.showVideoTrack('main.sl', 'trail', 1);
            }
            const drag = (peer: Peer, value: number, only: boolean) =>
                peer.run(() => {
                    const { edits, video } = peer.mixer;
                    edits.setControlLock('trail', 'opacity', true);
                    video.change('trail', 'opacity', value, only);
                    video.commit('trail', 'opacity', value, only);
                });
            await bothRead({ guest, host }, faded);
            drag(guest, 1, codeOnly);
            await bothRead({ guest, host }, MAIN);
            drag(host, 0.25, false);
            await bothRead({ guest, host }, withOptions('opacity: 0.25'));
            await host.run(() =>
                host.api.session.playbackRun('main.sl', 'Immediate' as never),
            );
            await waitFor(() => guest.playbacks.length > 0, 'the run');
            expect(guest.playbacks.at(-1)).toMatchObject({
                source: withOptions('opacity: 0.25'),
            });
        },
    );

    it('keeps a code-only move from playing on either peer', async () => {
        const { host, guest } = await withPictures();
        guest.run(() =>
            guest.mixer.video.commit('trail', 'opacity', 0.5, true),
        );
        await bothRead({ guest, host }, withOptions('opacity: 0.5'));
        expect([host.engine.videoMoves, guest.engine.videoMoves]).toEqual([
            [],
            [],
        ]);
        expect([opacity(host), opacity(guest)]).toEqual([1, 1]);
        expect(guest.mixer.store.ghost('trail')).toEqual({ opacity: 0.5 });
    });

    it('goes on with a drag through a run, and lands it at its release', async () => {
        const { host, guest } = await withPictures();
        const { video, edits } = guest.mixer;
        const runs = (peer: Peer) =>
            peer.playbacks.flatMap((cmd) =>
                cmd.kind === 'run' ? [cmd.source] : [],
            );
        const run = async (peer: Peer, count: number) => {
            await peer.run(() =>
                peer.api.session.playbackRun('main.sl', 'Immediate' as never),
            );
            await waitFor(
                () => [host, guest].every((p) => runs(p).length === count),
                `run ${count} on both`,
            );
        };
        guest.run(() => {
            edits.setControlLock('trail', 'opacity', true);
            video.change('trail', 'opacity', 0.5, false);
        });
        await waitFor(() => opacity(host) === 0.5, 'the drag on the host');
        await run(host, 1);
        // A run of the performer who drags lands the drag first.
        guest.run(() => edits.flush());
        await run(guest, 2);
        guest.run(() => video.change('trail', 'opacity', 0.3, false));
        await waitFor(() => opacity(host) === 0.3, 'the drag going on');
        guest.run(() => video.commit('trail', 'opacity', 0.2, false));
        await bothRead({ guest, host }, withOptions('opacity: 0.2'));
        await waitFor(() => opacity(host) === 0.2, 'the release on the host');
        await run(host, 3);
        expect(runs(guest)).toEqual([
            MAIN,
            withOptions('opacity: 0.5'),
            withOptions('opacity: 0.2'),
        ]);
        expect(runs(host)).toEqual(runs(guest));
    });

    it("moves a mixer fader on the other peer's engine during the drag", async () => {
        const { host, guest } = await running();
        guest.run(() => {
            guest.mixer.edits.setControlLock('bass', 'gain', true);
            guest.mixer.gain.change('bass', 3.5, false);
        });
        await waitFor(
            () => volts(host, 'bass-gain') !== undefined,
            "the drag on the host's engine",
        );
        expect(host.mixer.store.output('bass')?.gain.value).not.toBe(5);
        guest.run(() => guest.mixer.gain.commit('bass', false));
    });
});
