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
 *   peer's edit moves the slider mid-drag.
 * - Run lands a slider drag still in flight before the host compiles.
 * - A peer's live preview is dropped once its lock is released without a
 *   commit.
 * - Tabs peers open at once stay open through the snapshots racing them.
 * - Undo takes back only the peer's own edits.
 * - A mixer drag commits once on release; claims and takeovers reach both.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('hyperswarm', async () => ({
    default: (await import('./inMemorySwarm')).InMemorySwarm,
}));
vi.mock('../../components/monaco/languageServer/formatStatement', () => ({
    requestStatementFormat: vi.fn(async () => null),
}));

import { sliderControlLockId } from '../../../shared/controlLockIds';
import { createPeers, waitFor, type Peer } from './sessionPeers';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false });

const MAIN = [
    "const cutoff = $slider('cutoff', 1, 0, 5)",
    "bass: $saw('c2').lpf(cutoff)",
    '',
].join('\n');
const OTHER = "lead: $sine('c4')\n";
const THIRD = "pad: $tri('e3')\n";
const ROOM = 'reef-1234-test';
/** A slider bound to a `const` is grouped under the const's name. */
const CUTOFF_GROUP = ['cutoff'];
const CUTOFF_LOCK = sliderControlLockId(CUTOFF_GROUP, 'cutoff');

/** Long enough for any message in flight to cross both IPC hops and the swarm. */
const settle = () => new Promise((r) => setTimeout(r, 20));

let cleanup: (() => Promise<void>) | null = null;
afterEach(async () => {
    await cleanup?.();
    cleanup = null;
});

/** A host sharing `main.sl` and a guest it admitted, both showing it. */
async function inSession(): Promise<{ host: Peer; guest: Peer }> {
    const peers = await createPeers({
        'main.sl': MAIN,
        'other.sl': OTHER,
        'third.sl': THIRD,
    });
    cleanup = peers.dispose;
    const { host, guest } = peers;
    await waitFor(() => !!host.ui.files && !!guest.ui.files, 'mount');
    await host.run(() => host.ui.files.openFile('main.sl'));
    await waitFor(
        () => host.surface.shown?.text() === MAIN,
        'host shows main.sl',
    );
    await host.run(() =>
        host.ui.session.host({ displayName: 'Alice', roomCode: ROOM }),
    );
    const joined = guest.run(() =>
        guest.ui.session.join({ displayName: 'Bob', roomCode: ROOM }),
    );
    await waitFor(
        () => (host.snapshot().pendingJoinRequests?.length ?? 0) === 1,
        'join request',
    );
    const request = host.snapshot().pendingJoinRequests![0];
    await host.run(() => host.ui.session.approveJoin(request.id));
    await joined;
    await waitFor(() => guest.text('main.sl') === MAIN, 'guest shows main.sl');
    return { guest, host };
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

const withCutoff = (value: string) =>
    MAIN.replace("'cutoff', 1,", `'cutoff', ${value},`);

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

    it('commits a mixer drag once on release and syncs claims and takeovers', async () => {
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

        const claimed = await guest.run(() =>
            guest.api.session.claimSlot('main.sl', 'track:bass', 'explicit'),
        );
        expect(claimed.ok).toBe(true);
        const owner = (peer: Peer) =>
            peer.snapshot().claims?.['main.sl']?.['track:bass']?.peerId;
        await waitFor(
            () =>
                owner(host) === guest.snapshot().selfId &&
                owner(guest) === guest.snapshot().selfId,
            'the claim reaches both',
        );
        const refused = await host.run(() =>
            host.api.session.claimSlot(
                'main.sl',
                'track:bass',
                'explicit',
                false,
            ),
        );
        expect(refused.ok).toBe(false);
        const taken = await host.run(() =>
            host.api.session.claimSlot(
                'main.sl',
                'track:bass',
                'explicit',
                true,
            ),
        );
        expect(taken.ok).toBe(true);
        await waitFor(
            () =>
                owner(host) === host.snapshot().selfId &&
                owner(guest) === host.snapshot().selfId,
            'the takeover reaches both',
        );
    });
});
