// @vitest-environment jsdom

/**
 * The renderer side of a session, end to end without Electron: a host and a
 * guest renderer, each with its own buffers, editor models and Yjs binding,
 * driven through the calls the editor makes and synced through real
 * `SessionManager`s.
 *
 * - Text typed in either peer reaches both models.
 * - A slider drag shows only in the dragging peer's model until release,
 *   then lands in the shared doc as one edit and one undo step, even when a
 *   peer's edit moves the slider mid-drag; the drag's preview stays through
 *   that edit.
 * - Run lands a slider drag still in flight before the host compiles.
 * - A peer's live preview is dropped once its lock is released without a
 *   commit, and only that control's: other locks' previews and the peer's
 *   own drag stay. A panel's, which holds no lock, is dropped once a peer
 *   leaves.
 * - Tabs peers open at once stay open through the snapshots racing them.
 * - Undo takes back only the peer's own edits.
 * - A mixer drag commits once on release as one undo step of the dragging
 *   peer.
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

import {
    mixerControlLockId,
    sliderControlLockId,
} from '../../../shared/controlLockIds';
import { startSession } from './sessionFixture';
import { waitFor, type Peer } from './sessionPeers';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false });

const MAIN = [
    "const cutoff = $slider('cutoff', 1, 0, 5)",
    "bass: $saw('c2').lpf(cutoff)",
    '',
].join('\n');
const OTHER = "lead: $sine('c4')\n";
const THIRD = "pad: $tri('e3')\n";
/** A slider bound to a `const` is grouped under the const's name. */
const CUTOFF_GROUP = ['cutoff'];
const CUTOFF_LOCK = sliderControlLockId(CUTOFF_GROUP, 'cutoff');
const BASS_GAIN_LOCK = mixerControlLockId('bass', 'gain');

/** Long enough for any message in flight to cross both IPC hops and the swarm. */
const settle = () => new Promise((r) => setTimeout(r, 20));

let cleanup: (() => Promise<void>) | null = null;
afterEach(async () => {
    await cleanup?.();
    cleanup = null;
});

/** A host sharing `main.sl` and a guest it admitted, both showing it. */
async function inSession(): Promise<{ host: Peer; guest: Peer }> {
    const peers = await startSession(
        { 'main.sl': MAIN, 'other.sl': OTHER, 'third.sl': THIRD },
        'main.sl',
    );
    cleanup = peers.dispose;
    return peers;
}

/** The `callStart` of slider `label` in what `peer` shows, once its panel lists it. */
async function sliderAt(peer: Peer, label: string): Promise<number> {
    const find = () =>
        peer.ui.controls.views.sliders.find((s) => s.label === label);
    await waitFor(() => find() !== undefined, `slider ${label}`);
    return find()!.callStart;
}

/** The number of Yjs updates to `rel` that reach `peer`'s renderer from here on. */
function countDocUpdates(peer: Peer, rel: string): () => number {
    const from = peer.yjsUpdates.length;
    return () => peer.yjsUpdates.slice(from).filter((p) => p === rel).length;
}

const withCutoff = (value: string, source = MAIN) =>
    source.replace("'cutoff', 1,", `'cutoff', ${value},`);

const withBassGain = (source: string) =>
    source.replace('.lpf(cutoff)', '.lpf(cutoff).track({ gain: 4 })');

/** `peer` locks `controlId` in `main.sl` and streams a live value for it. */
function streamLive(peer: Peer, controlId: string): void {
    peer.run(() => {
        peer.modules.controlDrag.setSessionControlLock(
            'main.sl',
            controlId,
            true,
        );
        peer.modules.bridge.sendSessionLiveControl(
            controlId === CUTOFF_LOCK
                ? {
                      bufferPath: 'main.sl',
                      group: CUTOFF_GROUP,
                      kind: 'slider',
                      label: 'cutoff',
                      live: true,
                      value: 3,
                  }
                : {
                      action: { type: 'gain', value: 4 },
                      bufferPath: 'main.sl',
                      kind: 'mixer',
                      live: true,
                      main: false,
                      trackKey: 'bass',
                  },
        );
    });
}

function releaseLock(peer: Peer, controlId: string): void {
    peer.run(() =>
        peer.modules.controlDrag.setSessionControlLock(
            'main.sl',
            controlId,
            false,
        ),
    );
}

describe('two renderers in one session', () => {
    it('converges when both peers type', async () => {
        const { host, guest } = await inSession();
        host.model('main.sl').type(0, '// host\n');
        guest.model('main.sl').type(MAIN.length, '// guest\n');
        const both = `// host\n${MAIN}// guest\n`;
        await waitFor(
            () =>
                host.text('main.sl') === both && guest.text('main.sl') === both,
            'convergence',
        );
    });

    it('previews a slider drag in the dragging peer only and commits it once on release', async () => {
        const { host, guest } = await inSession();
        const at = await sliderAt(guest, 'cutoff');
        const hostUpdates = countDocUpdates(host, 'main.sl');

        guest.run(() => {
            guest.ui.actions.setSliderLock(at, true);
            guest.ui.actions.changeSlider(at, 2, 'move');
            guest.ui.actions.changeSlider(at, 3, 'move');
        });
        expect(guest.text('main.sl')).toBe(withCutoff('3'));
        await waitFor(
            () =>
                host.snapshot().controlLocks?.['main.sl']?.[CUTOFF_LOCK] !==
                undefined,
            'the lock reaches the host',
        );
        await settle();
        expect(host.text('main.sl')).toBe(MAIN);
        expect(host.manager.getDocContent('main.sl')).toBe(MAIN);
        expect(hostUpdates()).toBe(0);

        guest.run(() => {
            guest.ui.actions.changeSlider(at, 4, 'commit');
            guest.ui.actions.setSliderLock(at, false);
        });
        await waitFor(
            () => host.text('main.sl') === withCutoff('4'),
            'the drag reaches the host',
        );
        await settle();
        expect(hostUpdates()).toBe(1);
        expect(guest.text('main.sl')).toBe(withCutoff('4'));

        guest.run(() => guest.modules.bridge.runSessionUndoRedo('undo'));
        await waitFor(
            () =>
                host.text('main.sl') === MAIN && guest.text('main.sl') === MAIN,
            'one undo takes back the whole drag',
        );
    });

    it("lands a slider drag's release value once when a peer's edit moves the slider mid-drag", async () => {
        const { host, guest } = await inSession();
        const before = await sliderAt(guest, 'cutoff');
        guest.run(() => guest.ui.actions.changeSlider(before, 3, 'move'));
        host.model('main.sl').type(0, '// host\n');
        const moved = `// host\n${MAIN}`;
        await waitFor(
            () => guest.manager.getDocContent('main.sl') === moved,
            "the host's edit reaches the guest",
        );
        await waitFor(
            () => guest.text('main.sl') === withCutoff('3', moved),
            "the guest's drag preview stays through the host's edit",
        );
        await waitFor(
            () => guest.ui.controls.views.sliders[0]?.callStart !== before,
            'the panel follows the slider',
        );
        const hostUpdates = countDocUpdates(host, 'main.sl');
        const after = await sliderAt(guest, 'cutoff');
        guest.run(() => guest.ui.actions.changeSlider(after, 4, 'commit'));
        const released = `// host\n${withCutoff('4')}`;
        await waitFor(
            () =>
                host.manager.getDocContent('main.sl') === released &&
                host.text('main.sl') === released,
            'the release value reaches the host',
        );
        await settle();
        expect(guest.text('main.sl')).toBe(released);
        expect(host.manager.getDocContent('main.sl')).toBe(released);
        expect(hostUpdates()).toBe(1);
    });

    it('lands a slider drag in flight when Run is pressed before the host compiles', async () => {
        const { host, guest } = await inSession();
        const at = await sliderAt(guest, 'cutoff');
        guest.run(() => guest.ui.actions.changeSlider(at, 3, 'move'));
        expect(host.text('main.sl')).toBe(MAIN);

        await guest.run(() => guest.ui.runner.submit());
        await waitFor(
            () => host.playbacks.length > 0 && guest.playbacks.length > 0,
            'the run broadcast',
        );
        const run = host.playbacks[0];
        expect(run.kind).toBe('run');
        expect(run.kind === 'run' && run.source).toBe(withCutoff('3'));
        expect(host.text('main.sl')).toBe(withCutoff('3'));
    });

    it("drops a peer's live preview once its lock is released without a commit", async () => {
        const { host, guest } = await inSession();
        guest.run(() => {
            const drag = guest.modules.controlDrag;
            drag.setSessionControlLock('main.sl', CUTOFF_LOCK, true);
            guest.modules.bridge.sendSessionLiveControl({
                bufferPath: 'main.sl',
                group: CUTOFF_GROUP,
                kind: 'slider',
                label: 'cutoff',
                live: true,
                value: 3,
            });
        });
        await waitFor(
            () => host.text('main.sl') === withCutoff('3'),
            'the live preview on the host',
        );
        expect(
            host.modules.bridge.getSessionBridgeState().snapshot.controlLocks?.[
                'main.sl'
            ]?.[CUTOFF_LOCK]?.peerId,
        ).toBe(guest.snapshot().selfId);

        guest.run(() =>
            guest.modules.controlDrag.setSessionControlLock(
                'main.sl',
                CUTOFF_LOCK,
                false,
            ),
        );
        await waitFor(
            () => host.text('main.sl') === MAIN,
            'the host resyncs to the doc',
        );
        expect(guest.text('main.sl')).toBe(MAIN);
    });

    it("drops a guest's live preview from the host's code when the host leaves mid-drag", async () => {
        const { host, guest } = await inSession();
        const { model } = host.model('main.sl');
        streamLive(guest, CUTOFF_LOCK);
        await waitFor(
            () => model.getValue() === withCutoff('3'),
            'the live preview on the host',
        );

        await host.run(() => host.ui.session.leave());
        await waitFor(
            () => model.getValue() === MAIN,
            "the guest's preview leaves the host",
        );
    });

    it.each([
        ['guest dragging it', [-10.5, 3]],
        ['guest dragging it', [-10.5]],
        ['host', [-10.5]],
    ])(
        'forgets a keyframe drag when the %s leaves at %j',
        async (leaver, values) => {
            const code = 'env: $keyframes([[3, 0], [1, 1]], 1)\n';
            const { dispose, guest, host } = await startSession(
                { 'main.sl': code },
                'main.sl',
            );
            cleanup = dispose;
            const { model } = host.model('main.sl');
            const widths = () =>
                model
                    .getAllDecorations()
                    .filter(({ options }) => options.after);
            for (const value of values) {
                const params = {
                    keyframes: [
                        [value, 0],
                        [1, 1],
                    ],
                };
                guest.run(() =>
                    guest.modules.bridge.sendSessionLiveControl({
                        bufferPath: 'main.sl',
                        kind: 'inlinePanel',
                        live: true,
                        panelIndex: 0,
                        panelKind: 'keyframes',
                        params,
                        previewIntent: {
                            anchorOffset: code.indexOf('$keyframes'),
                            bufferPath: 'main.sl',
                            expectedCount: 2,
                            kind: 'keyframes',
                            ops: [
                                {
                                    field: 'value',
                                    index: 0,
                                    kind: 'setLiteral',
                                    lane: 0,
                                    text: `${value}`,
                                },
                            ],
                        },
                    }),
                );
                await waitFor(
                    () => model.getValue() === code.replace('3', `${value}`),
                    `${value} on the host`,
                );
            }
            expect(widths()).toHaveLength(1);
            const peer = leaver === 'host' ? host : guest;
            await peer.run(() => peer.ui.session.leave());
            await waitFor(() => widths().length === 0, 'the gap closes');
            expect(model.getValue()).toBe(code);
        },
    );

    it("drops only the released lock's preview while another lock on the file stays", async () => {
        const { host, guest } = await inSession();
        streamLive(guest, CUTOFF_LOCK);
        streamLive(guest, BASS_GAIN_LOCK);
        const both = withBassGain(withCutoff('3'));
        await waitFor(
            () => host.text('main.sl') === both,
            'both live previews on the host',
        );

        releaseLock(guest, CUTOFF_LOCK);
        await waitFor(
            () => host.text('main.sl') === withBassGain(MAIN),
            "the slider's preview leaves the host",
        );
        releaseLock(guest, BASS_GAIN_LOCK);
        await waitFor(
            () => host.text('main.sl') === MAIN,
            "the mixer's preview leaves the host",
        );
    });

    it("keeps a peer's own drag preview when another peer's lock is released", async () => {
        const { host, guest } = await inSession();
        const at = await sliderAt(host, 'cutoff');
        host.run(() => host.ui.actions.changeSlider(at, 2, 'move'));
        streamLive(guest, BASS_GAIN_LOCK);
        await waitFor(
            () => host.text('main.sl') === withBassGain(withCutoff('2')),
            "the guest's live preview beside the host's drag",
        );

        releaseLock(guest, BASS_GAIN_LOCK);
        await waitFor(
            () => host.text('main.sl') === withCutoff('2'),
            "the guest's preview leaves the host",
        );
        expect(host.manager.getDocContent('main.sl')).toBe(MAIN);
    });

    it('keeps the tabs both peers open at once through the snapshots racing them', async () => {
        const { host, guest } = await inSession();
        // Each open changes the shared tab list, so each peer's open races a
        // snapshot that lists the other's tab but not its own.
        const opens = [
            guest.run(() => guest.ui.files.openFile('other.sl')),
            host.run(() => host.ui.files.openFile('third.sl')),
        ];
        host.manager.updateDisplayName('Ann');
        await Promise.all(opens);
        const hasTab = (peer: Peer, rel: string) => {
            const abs = peer.absPath(rel);
            return peer.ui.files.buffers.some(
                (b) => b.kind === 'file' && b.filePath === abs,
            );
        };
        const all = ['main.sl', 'other.sl', 'third.sl'];
        await waitFor(
            () => all.every((rel) => hasTab(host, rel) && hasTab(guest, rel)),
            'both peers show every tab',
        );
        await settle();
        for (const rel of all) {
            expect(hasTab(host, rel)).toBe(true);
            expect(hasTab(guest, rel)).toBe(true);
        }
        expect(guest.ui.files.activeBufferId).toBe(guest.absPath('other.sl'));
        expect(host.ui.files.activeBufferId).toBe(host.absPath('third.sl'));
        expect(guest.text('other.sl')).toBe(OTHER);
        expect(host.text('third.sl')).toBe(THIRD);
        expect([...host.snapshot().openEditors!].sort()).toEqual(all);
        expect([...guest.snapshot().openEditors!].sort()).toEqual(all);
    });

    it("undoes only the peer's own edits", async () => {
        const { host, guest } = await inSession();
        host.model('main.sl').type(0, '// host\n');
        await waitFor(
            () => guest.text('main.sl') === `// host\n${MAIN}`,
            'host edit reaches guest',
        );
        guest.model('main.sl').type(`// host\n${MAIN}`.length, '// guest\n');
        const both = `// host\n${MAIN}// guest\n`;
        await waitFor(
            () => host.text('main.sl') === both,
            'guest edit reaches host',
        );

        host.run(() => host.modules.bridge.runSessionUndoRedo('undo'));
        await waitFor(
            () =>
                host.text('main.sl') === `${MAIN}// guest\n` &&
                guest.text('main.sl') === `${MAIN}// guest\n`,
            "host undo keeps the guest's edit",
        );
        guest.run(() => guest.modules.bridge.runSessionUndoRedo('undo'));
        await waitFor(
            () =>
                host.text('main.sl') === MAIN && guest.text('main.sl') === MAIN,
            "guest undo takes back only the guest's edit",
        );
        expect(
            host.run(() => host.modules.bridge.runSessionUndoRedo('undo')),
        ).toBe(true);
        await settle();
        expect(host.text('main.sl')).toBe(MAIN);
    });

    it('commits a mixer drag once on release', async () => {
        const { host, guest } = await inSession();
        guest.showMixerTrack('main.sl', 'bass');
        const hostUpdates = countDocUpdates(host, 'main.sl');
        guest.run(() => {
            guest.mixer.edits.setControlLock('bass', 'gain', true);
            guest.mixer.gain.change('bass', 4, false);
            guest.mixer.gain.change('bass', 3.5, false);
        });
        // The host shows the live drag as a preview; the doc waits for release.
        await waitFor(
            () => (host.text('main.sl') ?? '').includes('.track({ gain:'),
            'the live preview on the host',
        );
        expect(host.manager.getDocContent('main.sl')).toBe(MAIN);
        expect(hostUpdates()).toBe(0);

        guest.run(() => guest.mixer.gain.commit('bass', false));
        await waitFor(
            () =>
                host.manager.getDocContent('main.sl') !== MAIN &&
                guest.text('main.sl') === host.manager.getDocContent('main.sl'),
            'the gain reaches the doc',
        );
        await settle();
        const committed = host.manager.getDocContent('main.sl');
        expect(committed).toMatch(/\.track\(\{ gain: [\d.]+ \}\)/);
        expect(host.text('main.sl')).toBe(committed);
        expect(hostUpdates()).toBe(1);

        guest.run(() => guest.modules.bridge.runSessionUndoRedo('undo'));
        await waitFor(
            () =>
                host.manager.getDocContent('main.sl') === MAIN &&
                guest.text('main.sl') === MAIN,
            'one undo takes back the mixer drag',
        );
    });
});
