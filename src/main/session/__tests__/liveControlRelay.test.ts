/**
 * Control changes relay through the host to every peer as they happen: a
 * peer's mute and solo reach the host and the other guests at once and the
 * run a late joiner is handed, and a momentary button held by a peer that
 * leaves is released on every peer still in the session.
 */
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { codeStyleFromPrettier } from '@shoreline/lang';
import { resolvePrettierOptions } from '../../../shared/dsl/prettierOptions';
import type {
    SemanticControlIntent,
    SessionControlApplyEvent,
    SessionPlaybackCommand,
} from '../../../shared/sessionTypes';
import { readWorkspaceTree } from '../../workspaceTree';
import { SessionManager } from '../sessionManager';
import { makeBridge } from './sessionPeerDocs';

vi.mock('hyperswarm', async () => ({
    default: (await import('../../../renderer/session/__tests__/inMemorySwarm'))
        .InMemorySwarm,
}));
vi.mock('../localNetworkPermission', () => ({ askForLocalNetwork: () => {} }));

const STYLE = codeStyleFromPrettier(resolvePrettierOptions());
const MAIN = "const hit = $btn('hit')\nbass: $saw('c2').mul(hit)\n";
const ROOM = 'tide-4321-test';

async function waitFor(predicate: () => boolean, what: string): Promise<void> {
    const start = performance.now();
    while (!predicate()) {
        if (performance.now() - start > 2_000) {
            throw new Error(`Timed out waiting for ${what}`);
        }
        await new Promise((r) => setTimeout(r, 2));
    }
}

interface Member {
    manager: SessionManager;
    applies: SessionControlApplyEvent[];
    /** The peer who made each edit in `applies`, as a host hears it. */
    senders: (string | undefined)[];
    playbacks: SessionPlaybackCommand[];
}

let tmp: string;
const members: Member[] = [];

afterEach(async () => {
    for (const m of members.splice(0).reverse()) {
        await m.manager.leaveSession();
    }
    await fsp.rm(tmp, { force: true, recursive: true });
});

function member(name: string, workspace: string | null): Member {
    const applies: SessionControlApplyEvent[] = [];
    const senders: (string | undefined)[] = [];
    const playbacks: SessionPlaybackCommand[] = [];
    const manager = new SessionManager({
        ...makeBridge(),
        cacheRoot: path.join(tmp, `${name}-cache`),
        getCodeStyle: () => STYLE,
        getHostWorkspaceRoot: () => workspace,
        listWorkspaceTree: async (root) => readWorkspaceTree(root).entries,
        onClockConfig: () => {},
        onControlApply: (e, senderId) => {
            applies.push(e);
            senders.push(senderId);
        },
        onFileSaved: () => {},
        onPlaybackCommand: (cmd) => playbacks.push(cmd),
        onStateChange: () => {},
        onYjsUpdate: () => {},
    });
    const m = { applies, manager, playbacks, senders };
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

/** A host playing `main.sl` and two guests. */
async function session(): Promise<{ host: Member; a: Member; b: Member }> {
    tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'sl-live-relay-'));
    const workspace = path.join(tmp, 'ws');
    await fsp.mkdir(workspace);
    await fsp.writeFile(path.join(workspace, 'main.sl'), MAIN, 'utf8');
    const host = member('host', workspace);
    await host.manager.hostSession({ displayName: 'Host', roomCode: ROOM });
    await host.manager.openFile('main.sl');
    await host.manager.requestPlaybackRun('main.sl', 'Immediate');
    const a = await admit(host, 'A');
    const b = await admit(host, 'B');
    return { a, b, host };
}

/** A mute or solo click from `peer`, as the mixer sends it. */
async function click(
    peer: Member,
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
        expect(new Set(host.senders)).toEqual(
            new Set([a.manager.getSnapshot().selfId]),
        );

        const late = await admit(host, 'C');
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
