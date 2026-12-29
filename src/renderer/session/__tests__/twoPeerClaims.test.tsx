// @vitest-environment jsdom

/**
 * A control changes a value and never who holds the code around it, through
 * two real renderers: a slider or fader dragged by one peer in code the other
 * has not played yet leaves that code theirs, as does undoing the drag.
 * Typing the same value there takes the code, until that is undone.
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

import type { SliderDefinition } from '../../../shared/dsl/sliderTypes';
import { startSession } from './sessionFixture';
import { waitFor, type Peer } from './sessionPeers';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false });

const FILE = 'main.sl';
const KICK = "kick: $sine('c1')\n";
const BASS = "bass: $saw('c2').lpf($slider('cutoff', 800, 100, 5000))\n";

const CUTOFF: SliderDefinition = {
    group: ['bass'],
    label: 'cutoff',
    max: 5000,
    min: 100,
    moduleId: 'cutoff-sig',
    unit: 'number',
    value: 800,
} as SliderDefinition;

let cleanup: (() => Promise<void>) | null = null;
afterEach(async () => {
    await cleanup?.();
    cleanup = null;
});

/** A host and a guest in a session that plays `source`. */
async function playing(source: string): Promise<{ host: Peer; guest: Peer }> {
    const peers = await startSession({ [FILE]: source }, FILE);
    cleanup = peers.dispose;
    const { guest, host } = peers;
    await host.run(() => host.manager.requestPlaybackRun(FILE, 'Immediate'));
    await waitFor(() => guest.playbacks.length > 0, 'the patch plays');
    return peers;
}

/** Types `text` over `search` as `peer`, once `other` has it too. */
async function typeOver(
    [peer, other]: readonly [Peer, Peer],
    search: string,
    text: string,
): Promise<void> {
    const at = peer.text(FILE)!.indexOf(search);
    expect(at, search).toBeGreaterThanOrEqual(0);
    peer.model(FILE).type(at, text, at + search.length);
    await waitFor(
        () => other.text(FILE) === peer.text(FILE),
        `${text} on both`,
    );
}

/** Drags `peer`'s cutoff slider to `value`, once `other` has the code and
 *  nobody holds the slider. */
async function drag([peer, other]: readonly [Peer, Peer], value: number) {
    const find = () =>
        peer.ui.controls.views.sliders.find((s) => s.label === 'cutoff');
    await waitFor(
        () =>
            find() !== undefined &&
            (peer.engine.ui === null || find()!.moduleId !== null),
        'the slider',
    );
    await waitFor(
        () =>
            Object.values(peer.snapshot().controlLocks?.[FILE] ?? {}).length ===
            0,
        'the slider being let go of',
    );
    const at = find()!.callStart;
    peer.run(() => {
        peer.ui.actions.setSliderLock(at, true);
        peer.ui.actions.changeSlider(at, value - 1, 'move');
        peer.ui.actions.changeSlider(at, value, 'commit');
        peer.ui.actions.setSliderLock(at, false);
    });
    await waitFor(
        () => other.text(FILE)!.includes(`'cutoff', ${value},`),
        `${value} on both`,
    );
}

/** Who holds each edit of the file that does not play, by its id. */
const holders = (host: Peer): Record<string, string> =>
    Object.fromEntries(
        Object.entries(host.manager.getSnapshot().claims?.[FILE] ?? {}).map(
            ([id, { peerId }]) => [
                id,
                peerId === host.snapshot().selfId ? 'host' : 'guest',
            ],
        ),
    );

describe('a control moved by one peer', () => {
    it('leaves nothing to play in code that plays', async () => {
        const { guest, host } = await playing(BASS);
        for (const peer of [host, guest]) {
            peer.runControls(FILE, [CUTOFF], []);
        }
        await drag([guest, host], 1200);
        await waitFor(
            () => Object.keys(holders(host)).length === 0,
            'the value plays',
        );
        await drag([host, guest], 900);
        await waitFor(
            () => Object.keys(holders(host)).length === 0,
            'the next value plays',
        );
    });

    it("leaves another's module theirs, also when undone", async () => {
        const { guest, host } = await playing(BASS);
        await typeOver([host, guest], 'lpf', 'hpf');
        expect(holders(host)).toEqual({ 'track:bass::hpf': 'host' });
        await drag([guest, host], 1200);
        expect(holders(host)).toEqual({ 'track:bass::hpf': 'host' });

        guest.run(() => guest.modules.bridge.runSessionUndoRedo('undo'));
        await waitFor(
            () => host.text(FILE)!.includes("'cutoff', 800,"),
            'the undo on the host',
        );
        expect(holders(host)).toEqual({ 'track:bass::hpf': 'host' });
        guest.run(() => guest.modules.bridge.runSessionUndoRedo('redo'));
        await waitFor(
            () => host.text(FILE)!.includes("'cutoff', 1200,"),
            'the redo on the host',
        );
        expect(holders(host)).toEqual({ 'track:bass::hpf': 'host' });
    });

    it("leaves another's track that never played theirs", async () => {
        const { guest, host } = await playing(KICK);
        await typeOver([guest, host], KICK, `${KICK}${BASS}`);
        expect(holders(host)).toEqual({ 'track:bass': 'guest' });
        await drag([host, guest], 1200);
        expect(holders(host)).toEqual({ 'track:bass': 'guest' });
        host.showMixerTrack(FILE, 'bass');
        host.run(() => {
            host.mixer.gain.change('bass', 4, true);
            host.mixer.gain.commit('bass', true);
        });
        await waitFor(
            () => guest.text(FILE)!.includes('.track('),
            'the fader on both',
        );
        expect(holders(host)).toEqual({ 'track:bass': 'guest' });
    });

    it('is not mistaken for typing, which takes the code', async () => {
        const { guest, host } = await playing(BASS);
        await typeOver([host, guest], 'lpf', 'hpf');
        await typeOver([guest, host], '800', '1200');
        expect(holders(host)).toEqual({ 'track:bass::hpf': 'guest' });
    });
});

describe('typing over what another peer holds', () => {
    it('gives it back when undone', async () => {
        const { guest, host } = await playing(BASS);
        await typeOver([host, guest], 'lpf', 'hpf');
        await typeOver([guest, host], '800', '1200');
        expect(holders(host)).toEqual({ 'track:bass::hpf': 'guest' });
        guest.run(() => guest.modules.bridge.runSessionUndoRedo('undo'));
        await waitFor(
            () => host.text(FILE)!.includes("'cutoff', 800,"),
            'the undo on the host',
        );
        expect(holders(host)).toEqual({ 'track:bass::hpf': 'host' });
        guest.run(() => guest.modules.bridge.runSessionUndoRedo('redo'));
        await waitFor(
            () => host.text(FILE)!.includes("'cutoff', 1200,"),
            'the redo on the host',
        );
        expect(holders(host)).toEqual({ 'track:bass::hpf': 'guest' });
    });
});
