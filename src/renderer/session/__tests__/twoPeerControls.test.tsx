// @vitest-environment jsdom

/**
 * Every control a peer moves plays and shows on the other peer as it moves,
 * not only once it lands in the shared doc: sliders and mixer faders during
 * the drag, toggles and momentary buttons on press and release, and mute and
 * solo on click. A momentary button held by a peer that leaves is released.
 * A control held while the editor turns to another file, which may have one of
 * the same name, is let go in its own, and so is one whose call is deleted.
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
import { startSession } from './sessionFixture';
import { settle, waitFor, type Peer } from './sessionPeers';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false });

const MAIN = [
    "const cutoff = $slider('cutoff', 1, 0, 5)",
    "const hit = $btn('hit')",
    "const drone = $toggleBtn('drone', false)",
    "bass: $saw('c2').lpf(cutoff).mul(hit).mul(drone)",
    '',
].join('\n');

/** Another file with the same controls. */
const OTHER = `${MAIN}// other\n`;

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
    const peers = await startSession(
        { 'main.sl': MAIN, 'other.sl': OTHER },
        'main.sl',
    );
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

/** Press `peer`'s control `selector` in its panel, once it is there. */
async function press<E extends Element>(
    peer: Peer,
    selector: string,
): Promise<E> {
    const find = () => peer.panel.querySelector<E>(selector);
    await waitFor(() => find() !== null, `the panel's ${selector}`);
    const control = find()!;
    peer.run(() =>
        control.dispatchEvent(new Event('pointerdown', { bubbles: true })),
    );
    return control;
}

/** Turn `peer`'s editor to session path `rel`. */
async function turnTo(peer: Peer, rel: string): Promise<void> {
    await peer.run(() => peer.ui.files.openFile(rel));
    await waitFor(
        () => peer.text(rel) !== null && peer.surface.shown === peer.model(rel),
        `${peer.name} shows ${rel}`,
    );
}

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

describe('a control still held as it leaves the panel', () => {
    it("lands a slider's value in its own file alone", async () => {
        const { host, guest } = await running();
        const slider = await press<HTMLInputElement>(guest, '.slider-input');
        guest.run(() => {
            // React hears of a value set on the element itself only as an event.
            Reflect.set(
                HTMLInputElement.prototype,
                'value',
                String(Number(slider.max) * 0.6),
                slider,
            );
            slider.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await turnTo(guest, 'other.sl');
        guest.run(() => window.dispatchEvent(new Event('pointerup')));
        await waitFor(
            () => host.text('main.sl') === MAIN.replace('1, 0, 5', '3, 0, 5'),
            'the value on the host',
        );
        await settle();
        expect(guest.text('other.sl')).toBe(OTHER);
    });

    it.each<[string, (peers: { host: Peer; guest: Peer }) => unknown]>([
        ['the editor turns away', ({ guest }) => turnTo(guest, 'other.sl')],
        [
            'a peer deletes its call',
            ({ host }) => {
                const at = MAIN.indexOf("$btn('hit')");
                const { type } = host.model('main.sl');
                type(at, '0', at + "$btn('hit')".length);
            },
        ],
    ])('releases a button on both peers when %s', async (_, takeAway) => {
        const { host, guest } = await running();
        await press(guest, '.button-gate[aria-disabled="false"]');
        await waitFor(
            () => volts(host, HIT.moduleId) === 5,
            'the press on the host',
        );
        await takeAway({ guest, host });
        await waitFor(
            () =>
                volts(guest, HIT.moduleId) === 0 &&
                volts(host, HIT.moduleId) === 0 &&
                !liveValue(host, 'hit'),
            'the release',
        );
    });
});
