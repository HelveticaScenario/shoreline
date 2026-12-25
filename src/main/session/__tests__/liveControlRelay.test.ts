/**
 * Control changes relay through the host to every peer as they happen: a
 * peer's mute and solo reach the host and the other guests at once and the
 * run a late joiner is handed, and a momentary button held by a peer that
 * leaves is released on every peer still in the session.
 */
import { describe, expect, it, vi } from 'vitest';
import type {
    SemanticControlIntent,
    SessionControlApplyEvent,
    SessionPlaybackCommand,
} from '../../../shared/sessionTypes';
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

const MAIN = "const hit = $btn('hit')\nbass: $saw('c2').mul(hit)\n";

withSessionWorkspace({ 'main.sl': MAIN });

async function waitFor(predicate: () => boolean, what: string): Promise<void> {
    const start = performance.now();
    while (!predicate()) {
        if (performance.now() - start > 2_000) {
            throw new Error(`Timed out waiting for ${what}`);
        }
        await new Promise((r) => setTimeout(r, 2));
    }
}

/** An app that keeps the control moves and runs it is told to play. */
function recorder() {
    const applies: SessionControlApplyEvent[] = [];
    const playbacks: SessionPlaybackCommand[] = [];
    return {
        applies,
        onControlApply: (e: SessionControlApplyEvent) => {
            applies.push(e);
        },
        onPlaybackCommand: (cmd: SessionPlaybackCommand) => {
            playbacks.push(cmd);
        },
        playbacks,
    };
}

/** A host playing `main.sl` and two guests. */
async function session() {
    const host = await startSession(recorder());
    await host.manager.openFile('main.sl');
    await host.manager.requestPlaybackRun('main.sl', 'Immediate');
    const a = member('A', recorder());
    const b = member('B', recorder());
    await letIn(host, [a, b]);
    return { a, b, host };
}

/** A mute or solo click from `peer`, as the mixer sends it. */
async function click(
    peer: { manager: SessionManager },
    prop: 'mute' | 'solo',
    value: boolean,
): Promise<void> {
    const intent: SemanticControlIntent = {
        action: { prop, type: 'state', value },
        bufferPath: 'main.sl',
        kind: 'mixer',
        main: false,
        trackKey: 'bass',
    };
    await peer.manager.commitControlIntent(intent);
    peer.manager.sendLiveControl({ ...intent, kind: 'mixer' });
}

const stateEvent =
    (prop: 'mute' | 'solo', value: boolean) => (e: SessionControlApplyEvent) =>
        e.kind === 'mixer' &&
        e.action.type === 'state' &&
        e.action.prop === prop &&
        e.action.value === value;

const gateEvent = (pressed: boolean) => (e: SessionControlApplyEvent) =>
    e.kind === 'button' && e.label === 'hit' && e.pressed === pressed;

describe('controls relay to every peer live', () => {
    it("relays a guest's mute and solo to the host and the other guest, and hands them to a late joiner", async () => {
        const { a, b, host } = await session();
        await click(a, 'mute', true);
        await click(a, 'solo', true);
        await waitFor(
            () =>
                [host, b].every(
                    (m) =>
                        m.applies.some(stateEvent('mute', true)) &&
                        m.applies.some(stateEvent('solo', true)),
                ),
            'the mute and solo on the host and guest B',
        );
        expect(a.applies.some(stateEvent('mute', true))).toBe(false);

        const late = member('C', recorder());
        await letIn(host, [late]);
        await waitFor(
            () => late.playbacks.some((p) => p.kind === 'run'),
            "the late joiner's run",
        );
        const run = late.playbacks.find((p) => p.kind === 'run');
        const source = run?.kind === 'run' ? run.source : '';
        expect(source).not.toBe(MAIN);
        expect(host.manager.getDocContent('main.sl')).not.toBe(MAIN);
        expect(source).toBe(host.manager.getDocContent('main.sl'));
    });

    it('releases a momentary button on every peer when the guest holding it leaves', async () => {
        const { a, b, host } = await session();
        const press = (pressed: boolean): SessionControlApplyEvent => ({
            bufferPath: 'main.sl',
            group: ['hit'],
            kind: 'button',
            label: 'hit',
            mode: 'gate',
            pressed,
        });
        a.manager.sendLiveControl(press(true));
        await waitFor(
            () => [host, b].every((m) => m.applies.some(gateEvent(true))),
            'the press on the host and guest B',
        );
        expect([host, b].some((m) => m.applies.some(gateEvent(false)))).toBe(
            false,
        );

        await a.manager.leaveSession();
        await waitFor(
            () => [host, b].every((m) => m.applies.some(gateEvent(false))),
            'the release on the host and guest B',
        );
    });

    it('lets go of nothing a leaving guest already released', async () => {
        const { a, b, host } = await session();
        const event = (pressed: boolean): SessionControlApplyEvent => ({
            bufferPath: 'main.sl',
            group: ['hit'],
            kind: 'button',
            label: 'hit',
            mode: 'gate',
            pressed,
        });
        a.manager.sendLiveControl(event(true));
        a.manager.sendLiveControl(event(false));
        await waitFor(
            () => b.applies.some(gateEvent(false)),
            'the release on guest B',
        );
        await a.manager.leaveSession();
        await waitFor(
            () => host.manager.getSnapshot().peers.length === 2,
            'A leaves',
        );
        expect(b.applies.filter(gateEvent(false))).toHaveLength(1);
    });
});
