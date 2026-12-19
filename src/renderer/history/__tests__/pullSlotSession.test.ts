import { afterEach, describe, expect, test, vi } from 'vitest';
import { HostClaimStore } from '../../../main/session/hostClaims';
import { HostFacetTracker } from '../../../main/session/hostFacetTracker';
import { HostPlaybackController } from '../../../main/session/hostPlayback';
import { runPlayback } from '../../../main/session/__tests__/playbackRun';
import {
    createPeerDocs,
    makeBridge,
} from '../../../main/session/__tests__/sessionPeerDocs';
import { realTextModel } from '../../app/__tests__/textModel';
import { registerBufferHooks } from '../../session/editorYjsBinding';
import { YjsModelBinding } from '../../session/yjsModelBinding';
import { pullSlot } from '../pullSlot';

vi.mock('../../electronAPI', () => ({ default: {} }));

const FILE = 'song.sl';
const HOST = 'peer-host';
const ANA = 'peer-ana';
const ME = 'peer-me';
const PLAYING = "bass: $saw('c2').lpf(800)\nlead: $sine('c5')\n";
const NODE = "bass: $saw('c1').lpf(400)\nlead: $sine('c5')\n";

const cleanups: (() => void)[] = [];
afterEach(() => {
    cleanups.splice(0).forEach((cleanup) => cleanup());
});

/**
 * The host's shared document, claims and facet tracker over a playing
 * `PLAYING`, with Ana as a peer document and this player's buffer as a real
 * editor model bound to the session through the renderer's Yjs binding.
 */
async function session() {
    const claims = new HostClaimStore();
    const tracker = new HostFacetTracker();
    const playback = new HostPlaybackController(makeBridge(), () => {});
    const peers = createPeerDocs({
        filePath: FILE,
        guestPeerIds: [ANA],
        hostPeerId: HOST,
        initialSource: PLAYING,
        onTextMutated: (mutation) => {
            if (playback.isPlaying()) {
                tracker.handleMutation(
                    mutation,
                    mutation.authorKind === 'local-renderer'
                        ? HOST
                        : (mutation.authorPeerId ?? null),
                    playback.getCommittedSlotSources(mutation.filePath),
                    claims,
                );
            }
        },
    });
    cleanups.push(peers.dispose);
    runPlayback(playback, FILE, PLAYING, 'Immediate', HOST);
    tracker.onPlaybackCommitted(
        FILE,
        peers.docs.getContent(FILE),
        playback.getCommittedSlotSources(FILE),
        claims,
    );

    const live = realTextModel(PLAYING, 'file:///ws/song.sl');
    const sendUpdate = vi.fn((_path: string, update: Uint8Array) =>
        peers.docs.applyRemoteUpdate(FILE, update, false, ME),
    );
    const binding = new YjsModelBinding({
        alwaysOn: true,
        closeFile: () => {},
        eolLf: 0,
        getDocState: async () => peers.docs.encodeState(FILE),
        getModel: () => live.model,
        isActiveModel: () => true,
        isConnected: () => true,
        isSessionDoc: () => true,
        onModelSynced: () => {},
        onRemoteContent: () => {},
        openFile: () => Promise.reject(new Error('unused')),
        sendUpdate,
    });
    const changes = live.model.onDidChangeContent((event) =>
        binding.applyLocalChanges(FILE, event.changes),
    );
    const hooks = registerBufferHooks(
        binding,
        () => new Map([[live.model.uri.toString(), FILE]]),
    );
    cleanups.push(() => {
        hooks();
        changes.dispose();
        binding.disposeAll();
    });
    binding.attachModel(FILE, live.model);
    await vi.waitFor(() => expect(binding.getText(FILE)).toBe(PLAYING));

    const owners = () =>
        Object.fromEntries(
            Object.entries(claims.getSnapshot()[FILE] ?? {}).map(
                ([id, claim]) => [id, claim.peerId],
            ),
        );
    return { binding, live, owners, peers, sendUpdate };
}

describe('pullSlot in a session', () => {
    test("sends one shared-document update and takes the slot's claim from its last editor", async () => {
        const { binding, live, owners, peers, sendUpdate } = await session();
        peers.editReplace(ANA, 'lpf(800)', 'lpf(900)');
        expect(owners()).toEqual({ 'track:bass::lpf.0': ANA });
        const anaText = peers.docs.getContent(FILE)!;
        binding.applyRemoteUpdate(FILE, peers.docs.encodeState(FILE)!);
        expect(live.text()).toBe(anaText);

        sendUpdate.mockClear();
        expect(pullSlot(live.model, NODE, 'track:bass')).toBeNull();
        expect(sendUpdate).toHaveBeenCalledTimes(1);
        expect(peers.docs.getContent(FILE)).toBe(NODE);
        expect(peers.peer(ANA).text.toJSON()).toBe(NODE);
        const held = Object.entries(owners()).filter(([id]) =>
            id.startsWith('track:bass'),
        );
        expect(held.length).toBeGreaterThan(0);
        expect(held.every(([, peerId]) => peerId === ME)).toBe(true);

        expect(binding.undo(FILE)).toBe(true);
        expect(peers.docs.getContent(FILE)).toBe(anaText);
    });
});
