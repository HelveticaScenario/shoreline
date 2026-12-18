import { describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import type { SessionPlaybackCommand } from '../../../shared/sessionTypes';
import { HostClaimStore } from '../hostClaims';
import { HostFacetTracker } from '../hostFacetTracker';
import { HostPlaybackController } from '../hostPlayback';
import type { SessionHostBridge } from '../sessionTypesInternal';
import { WorkspaceDocStore } from '../workspaceDoc';

const USER_REPRO_PATCH = [
    "keys: $enosc('c', $enosc.scale.fifthsMinor, {",
    '  crossFm:2,',
    '  fold:8',
    '}).reverb(2)',
].join('\n');

function makeBridge(): SessionHostBridge {
    return {
        cacheRoot: '/tmp/test-cache',
        getCodeStyle: () => ({
            bracketSpacing: true,
            printWidth: 80,
            quote: "'",
            tabWidth: 2,
            trailingComma: true,
            useTabs: false,
        }),
        getHostWorkspaceRoot: () => '/tmp/ws',
        listWorkspaceTree: async () => [],
        onClockConfig: vi.fn(),
        onFileSaved: vi.fn(),
        onPlaybackCommand: vi.fn(),
        onStateChange: vi.fn(),
        onYjsUpdate: vi.fn(),
    };
}

/**
 * Harness connecting a Host `WorkspaceDocStore` + `HostClaimStore` +
 * `HostFacetTracker` + `HostPlaybackController` to real peer `Y.Doc`s
 * (host renderer + guest A + guest B) for realistic character-by-character CRDT testing.
 */
function createHarness(initialSource: string, filePath = 'song.sl') {
    const claims = new HostClaimStore();
    const tracker = new HostFacetTracker();
    const broadcasts: SessionPlaybackCommand[] = [];
    const playback = new HostPlaybackController(makeBridge(), (cmd) =>
        broadcasts.push(cmd),
    );
    const hostPeerId = 'peer-host';

    const peers = new Map<
        string,
        { doc: Y.Doc; text: Y.Text; undo: Y.UndoManager }
    >();

    const docs = new WorkspaceDocStore({
        onNetworkUpdate: (_path, update, excludePeerId) => {
            for (const [peerId, peer] of peers) {
                if (peerId === hostPeerId || peerId === excludePeerId) {
                    continue;
                }
                Y.applyUpdate(peer.doc, update, 'remote');
            }
        },
        onRendererUpdate: (_path, update) => {
            const hostPeer = peers.get(hostPeerId);
            if (hostPeer) {
                Y.applyUpdate(hostPeer.doc, update, 'remote');
            }
        },
        onTextMutated: (mutation) => {
            if (!playback.isPlaying()) {
                return;
            }
            const authorPeerId =
                mutation.authorKind === 'local-renderer'
                    ? hostPeerId
                    : (mutation.authorPeerId ?? null);
            const committed = playback.getCommittedSlotSources(
                mutation.filePath,
            );
            tracker.handleMutation(mutation, authorPeerId, committed, claims);
        },
    });

    docs.ensureDoc(filePath, initialSource);
    const initialState = docs.encodeState(filePath)!;

    const addPeer = (peerId: string) => {
        const doc = new Y.Doc();
        Y.applyUpdate(doc, initialState, 'hydrate');
        const text = doc.getText('content');
        const undo = new Y.UndoManager(text, {
            captureTimeout: 0,
            trackedOrigins: new Set(['local']),
        });
        doc.on('update', (update: Uint8Array, origin: unknown) => {
            if (origin !== 'local' && origin !== undo) {
                return;
            }
            if (peerId === hostPeerId) {
                docs.applyLocalRendererUpdate(filePath, update);
            } else {
                docs.applyRemoteUpdate(filePath, update, false, peerId);
            }
        });
        peers.set(peerId, { doc, text, undo });
        return peers.get(peerId)!;
    };

    const host = addPeer(hostPeerId);
    const guest = addPeer('peer-guest');
    const guest2 = addPeer('peer-guest-2');

    const editReplace = (
        peerId: string,
        search: string,
        replacement: string,
    ) => {
        const peer = peers.get(peerId)!;
        const current = peer.text.toJSON();
        const idx = current.indexOf(search);
        if (idx === -1) {
            throw new Error(
                `Could not find "${search}" in peer ${peerId} doc:\n${current}`,
            );
        }
        peer.doc.transact(() => {
            if (search.length > 0) {
                peer.text.delete(idx, search.length);
            }
            if (replacement.length > 0) {
                peer.text.insert(idx, replacement);
            }
        }, 'local');
    };

    const runPlayback = (senderId: string, scope?: 'claimed') => {
        const source = docs.getContent(filePath)!;
        const targetSlotIds =
            scope === 'claimed'
                ? claims.claimedSlotsForPeer(filePath, senderId)
                : undefined;
        const excludedClaimIds =
            scope === undefined && playback.isPlaying()
                ? claims.slotsClaimedByOthers(filePath, senderId)
                : undefined;
        const cmd = playback.run(
            filePath,
            source,
            'Immediate',
            senderId,
            undefined,
            targetSlotIds,
            excludedClaimIds && excludedClaimIds.size > 0
                ? excludedClaimIds
                : undefined,
        );
        claims.releaseSlotsForPeer(
            filePath,
            senderId,
            playback.getLastCommittedSlotIds(),
        );
        tracker.onPlaybackCommitted(
            filePath,
            docs.getContent(filePath),
            playback.getCommittedSlotSources(filePath),
            claims,
            (rel) => docs.resolveRelativePosition(filePath, rel),
        );
        return cmd as Extract<SessionPlaybackCommand, { kind: 'run' }>;
    };

    const claimOwners = () => {
        const buf = claims.getSnapshot()[filePath] ?? {};
        const out: Record<string, string> = {};
        for (const [id, rec] of Object.entries(buf)) {
            out[id] = rec.peerId;
        }
        return out;
    };

    const dispose = () => {
        for (const p of peers.values()) {
            p.undo.destroy();
            p.doc.destroy();
        }
        docs.dispose();
    };

    return {
        broadcasts,
        claimOwners,
        claims,
        dispose,
        docs,
        editReplace,
        filePath,
        guest,
        guest2,
        host,
        hostPeerId,
        playback,
        runPlayback,
        tracker,
    };
}

describe('HostFacetTracker', () => {
    it('attributes crossFm and reverb edits independently across Backspace + typing on keys: $enosc(...)', () => {
        const h = createHarness(USER_REPRO_PATCH);
        try {
            // Start playback so `track:keys` is committed.
            h.runPlayback(h.hostPeerId);
            expect(h.claimOwners()).toEqual({});

            // Host edits `crossFm:2` -> Backspace (`crossFm:,`, syntax error!) -> types `3` (`crossFm:3`)
            h.editReplace(h.hostPeerId, 'crossFm:2', 'crossFm:');
            h.editReplace(h.hostPeerId, 'crossFm:,', 'crossFm:3,');
            expect(h.claimOwners()).toEqual({
                'track:keys::enosc.crossFm': h.hostPeerId,
            });

            // Guest edits `.reverb(2)` -> Backspace (`.reverb()`, valid!) -> types `4` (`.reverb(4)`)
            h.editReplace('peer-guest', '.reverb(2)', '.reverb()');
            expect(h.claimOwners()).toEqual({
                'track:keys::enosc.crossFm': h.hostPeerId,
                'track:keys::reverb.0': 'peer-guest',
            });
            h.editReplace('peer-guest', '.reverb()', '.reverb(4)');
            expect(h.claimOwners()).toEqual({
                'track:keys::enosc.crossFm': h.hostPeerId,
                'track:keys::reverb.0': 'peer-guest',
            });

            // Whitespace edits by Guest (e.g. `crossFm: 3` or trailing spaces) NEVER steal Host's facet!
            h.editReplace('peer-guest', 'crossFm:3', 'crossFm: 3');
            expect(h.claimOwners()).toEqual({
                'track:keys::enosc.crossFm': h.hostPeerId,
                'track:keys::reverb.0': 'peer-guest',
            });

            // Host presses Cmd+Enter -> applies ONLY `crossFm:3`, leaving `.reverb(4)` dirty & owned by Guest!
            const hostRun = h.runPlayback(h.hostPeerId, 'claimed');
            expect(hostRun.kind).toBe('run');
            if (hostRun.kind === 'run') {
                expect(hostRun.source).toMatch(/crossFm:\s*3/);
                expect(hostRun.source).toContain('.reverb(2)');
            }
            expect(h.claimOwners()).toEqual({
                'track:keys::reverb.0': 'peer-guest',
            });

            // Guest presses Cmd+Enter -> applies `.reverb(4)` on top of Host's `crossFm:3`!
            const guestRun = h.runPlayback('peer-guest', 'claimed');
            expect(guestRun.kind).toBe('run');
            if (guestRun.kind === 'run') {
                expect(guestRun.source).toMatch(/crossFm:\s*3/);
                expect(guestRun.source).toContain('.reverb(4)');
            }
            expect(h.claimOwners()).toEqual({});
        } finally {
            h.dispose();
        }
    });

    it('attributes concurrent edits accurately even when Guest edits .reverb(2)->4 WHILE Host has crossFm:, syntax-broken', () => {
        const h = createHarness(USER_REPRO_PATCH);
        try {
            h.runPlayback(h.hostPeerId);

            // Step 1: Host presses Backspace on `crossFm:2` -> `crossFm:,` (syntax broken!)
            h.editReplace(h.hostPeerId, 'crossFm:2', 'crossFm:');
            expect(h.claimOwners()).toEqual({});

            // Step 2: WHILE `track:keys` is syntax-broken, Guest deletes `2` and types `4` in `.reverb(4)`!
            h.editReplace('peer-guest', '.reverb(2)', '.reverb()');
            h.editReplace('peer-guest', '.reverb()', '.reverb(4)');

            // Step 3: Host finishes typing `3` -> `crossFm:3` (valid syntax restored!)
            h.editReplace(h.hostPeerId, 'crossFm:,', 'crossFm:3,');

            // BOTH peers MUST own their exact respective facet!
            expect(h.claimOwners()).toEqual({
                'track:keys::enosc.crossFm': h.hostPeerId,
                'track:keys::reverb.0': 'peer-guest',
            });
        } finally {
            h.dispose();
        }
    });

    it('handles reverse order (Guest edits reverb first, then Host breaks & fixes crossFm)', () => {
        const h = createHarness(USER_REPRO_PATCH);
        try {
            h.runPlayback(h.hostPeerId);

            // Guest edits `.reverb(2)` -> `.reverb(4)` first
            h.editReplace('peer-guest', '.reverb(2)', '.reverb(4)');
            expect(h.claimOwners()).toEqual({
                'track:keys::reverb.0': 'peer-guest',
            });

            // Host presses Backspace on `crossFm:2` -> `crossFm:,` (syntax broken), then types `3`
            h.editReplace(h.hostPeerId, 'crossFm:2', 'crossFm:');
            h.editReplace(h.hostPeerId, 'crossFm:,', 'crossFm:3,');

            expect(h.claimOwners()).toEqual({
                'track:keys::enosc.crossFm': h.hostPeerId,
                'track:keys::reverb.0': 'peer-guest',
            });
        } finally {
            h.dispose();
        }
    });

    it('enforces last-editor-wins on the same facet and auto-releases immediately on revert or Undo', () => {
        const h = createHarness(USER_REPRO_PATCH);
        try {
            h.runPlayback(h.hostPeerId);

            // Host edits `crossFm:2` -> `crossFm:3`, Guest edits `.reverb(2)` -> `.reverb(4)`
            h.editReplace(h.hostPeerId, 'crossFm:2', 'crossFm:3');
            h.editReplace('peer-guest', '.reverb(2)', '.reverb(4)');
            expect(h.claimOwners()).toEqual({
                'track:keys::enosc.crossFm': h.hostPeerId,
                'track:keys::reverb.0': 'peer-guest',
            });

            // Guest edits `crossFm:3` -> `crossFm:5` -> last editor wins!
            h.editReplace('peer-guest', 'crossFm:3', 'crossFm:5');
            expect(h.claimOwners()).toEqual({
                'track:keys::enosc.crossFm': 'peer-guest',
                'track:keys::reverb.0': 'peer-guest',
            });

            // Host edits `crossFm:5` back to committed `crossFm:2` -> clean facet auto-releases!
            h.editReplace(h.hostPeerId, 'crossFm:5', 'crossFm:2');
            expect(h.claimOwners()).toEqual({
                'track:keys::reverb.0': 'peer-guest',
            });

            // Guest reverts `.reverb(4)` back to `.reverb(2)` -> auto-releases too!
            h.editReplace('peer-guest', '.reverb(4)', '.reverb(2)');
            expect(h.claimOwners()).toEqual({});

            // Fresh edit + Yjs Undo (Cmd+Z) auto-releases immediately!
            h.editReplace('peer-guest', '.reverb(2)', '.reverb(4)');
            expect(h.claimOwners()).toEqual({
                'track:keys::reverb.0': 'peer-guest',
            });
            h.guest.undo.undo();
            expect(h.docs.getContent(h.filePath)).toContain('.reverb(2)');
            expect(h.claimOwners()).toEqual({});
        } finally {
            h.dispose();
        }
    });

    it('splits an explicit whole-slot claim without orphaning existing dirty sibling facets', () => {
        const h = createHarness(USER_REPRO_PATCH);
        try {
            h.runPlayback(h.hostPeerId);

            // Host explicitly claims whole `track:keys` and edits `crossFm:2` -> `crossFm:3`
            h.claims.claim(h.filePath, 'track:keys', h.hostPeerId, 'explicit');
            h.editReplace(h.hostPeerId, 'crossFm:2', 'crossFm:3');
            expect(h.claimOwners()).toEqual({
                'track:keys': h.hostPeerId,
            });

            // Guest edits `.reverb(2)` -> `.reverb(4)` -> Guest gets `reverb.0` AND Host retains `enosc.crossFm`!
            h.editReplace('peer-guest', '.reverb(2)', '.reverb(4)');
            expect(h.claimOwners()).toEqual({
                'track:keys::enosc.crossFm': h.hostPeerId,
                'track:keys::reverb.0': 'peer-guest',
            });
        } finally {
            h.dispose();
        }
    });

    it('attributes Host semantic control commits (e.g. slider/mixer) to the committing peer', () => {
        const h = createHarness(USER_REPRO_PATCH);
        try {
            h.runPlayback(h.hostPeerId);

            // Simulate Guest committing a mute toggle via Host atomic edit
            h.docs.applyHostAtomicEdits(
                h.filePath,
                [{ end: 0, start: 0, text: '_' }],
                'peer-guest',
            );
            expect(h.claimOwners()).toEqual({
                'track:keys::state': 'peer-guest',
            });

            // Host edits `fold:8` -> `fold:4`
            h.editReplace(h.hostPeerId, 'fold:8', 'fold:4');
            expect(h.claimOwners()).toEqual({
                'track:keys::enosc.fold': h.hostPeerId,
                'track:keys::state': 'peer-guest',
            });
        } finally {
            h.dispose();
        }
    });

    it('granularly attributes adding, removing, reordering modules, routing changes, and uncommitted added-module param edits', () => {
        const initial = [
            "keys: $enosc('c', $enosc.scale.fifthsMinor, {",
            '  crossFm:2,',
            '  fold:8',
            '}).lpf(800).reverb(2)',
        ].join('\n');
        const h = createHarness(initial);
        try {
            h.runPlayback(h.hostPeerId);

            // Host edits `crossFm:2` -> `3`
            h.editReplace(h.hostPeerId, 'crossFm:2', 'crossFm:3');
            // Guest adds `.delay(0.5)` at end of chain
            h.editReplace('peer-guest', '.reverb(2)', '.reverb(2).delay(0.5)');
            // Guest changes routing `keys:` -> `keys$2:`
            h.editReplace('peer-guest', 'keys:', 'keys$2:');
            expect(h.claimOwners()).toEqual({
                'track:keys::delay': 'peer-guest',
                'track:keys::enosc.crossFm': h.hostPeerId,
                'track:keys::routing': 'peer-guest',
            });

            // Host edits param inside Guest's uncommitted `.delay(0.5)` -> `.delay(0.8)`:
            // last editor wins on the uncommitted added module `delay`!
            h.editReplace(h.hostPeerId, '.delay(0.5)', '.delay(0.8)');
            expect(h.claimOwners()).toEqual({
                'track:keys::delay': h.hostPeerId,
                'track:keys::enosc.crossFm': h.hostPeerId,
                'track:keys::routing': 'peer-guest',
            });

            // Host applies -> commits `crossFm:3` + `.delay(0.8)`, keeping Guest's routing `$2` dirty!
            const hostRun = h.runPlayback(h.hostPeerId, 'claimed');
            expect(hostRun.kind).toBe('run');
            if (hostRun.kind === 'run') {
                expect(hostRun.source).toContain('keys: $enosc');
                expect(hostRun.source).toContain('crossFm:3');
                expect(hostRun.source).toContain('.delay(0.8)');
            }
            expect(h.claimOwners()).toEqual({
                'track:keys::routing': 'peer-guest',
            });

            // Guest applies routing `$2`, then Host edits `.reverb(2)` -> `.reverb(4)` while Guest removes `.delay(0.8)` through syntax-broken Backspace steps!
            h.runPlayback('peer-guest', 'claimed');
            h.editReplace(h.hostPeerId, '.reverb(2)', '.reverb(4)');
            h.editReplace('peer-guest', '.delay(0.8)', '.delay(');
            h.editReplace('peer-guest', '.delay(', '');
            expect(h.claimOwners()).toEqual({
                'track:keys::delay': 'peer-guest',
                'track:keys::reverb.0': h.hostPeerId,
            });

            // Reordering `.lpf(800)` & `.reverb(4)` falls back cleanly to `::body` owned by the reordering peer.
            h.editReplace(
                'peer-guest',
                '.lpf(800).reverb(4)',
                '.reverb(4).lpf(800)',
            );
            expect(h.claimOwners()).toEqual({
                'track:keys::body': 'peer-guest',
            });
        } finally {
            h.dispose();
        }
    });

    it('claims track deletion via ::delete, preserves track during other peer apply, and releases on commit or Undo', () => {
        const twoTracks = [
            "keys: $saw('c3').reverb(2)",
            "lead: $sine('e4')",
        ].join('\n');
        const h = createHarness(twoTracks);
        try {
            h.runPlayback(h.hostPeerId);

            // Host edits `keys` reverb, Guest deletes `lead:`
            h.editReplace(h.hostPeerId, '.reverb(2)', '.reverb(4)');
            h.editReplace('peer-guest', "\nlead: $sine('e4')", '');
            expect(h.claimOwners()).toEqual({
                'track:keys::reverb.0': h.hostPeerId,
                'track:lead::delete': 'peer-guest',
            });

            // Host presses Cmd+Enter -> applies `keys` reverb while RETAINING `lead:` in audio!
            const hostRun = h.runPlayback(h.hostPeerId, 'claimed');
            expect(hostRun.kind).toBe('run');
            if (hostRun.kind === 'run') {
                expect(hostRun.source).toContain('.reverb(4)');
                expect(hostRun.source).toContain("lead: $sine('e4')");
            }
            expect(h.claimOwners()).toEqual({
                'track:lead::delete': 'peer-guest',
            });

            // Guest presses Cmd+Z (Undo) -> `lead:` restored, `::delete` immediately auto-releases!
            h.guest.undo.undo();
            expect(h.claimOwners()).toEqual({});

            // Guest deletes `lead:` again and presses Cmd+Enter -> deletion commits & releases!
            h.editReplace('peer-guest', "\nlead: $sine('e4')", '');
            expect(h.claimOwners()).toEqual({
                'track:lead::delete': 'peer-guest',
            });
            const guestRun = h.runPlayback('peer-guest', 'claimed');
            expect(guestRun.kind).toBe('run');
            if (guestRun.kind === 'run') {
                expect(guestRun.source).not.toContain('lead:');
            }
            expect(h.claimOwners()).toEqual({});
        } finally {
            h.dispose();
        }
    });

    it('tracks granular facet claims alongside top-level function, let, destructuring, and imperative statements', () => {
        const patch = [
            'const cfg = { cutoff: 800 }',
            'function bump() { cfg.cutoff = 1200 }',
            'bump()',
            'const [noteA, noteB] = ["c3", "g2"]',
            'let level = 2',
            'for (let i = 0; i < 2; i++) { level += 0.5 }',
            'keys: $saw(noteA).lpf(cfg.cutoff).amp(level).reverb(2)',
            'bass: $sine(noteB)',
        ].join('\n');
        const h = createHarness(patch);
        try {
            h.runPlayback(h.hostPeerId);
            expect(h.claimOwners()).toEqual({});

            // Host edits the top-level `for` statement (`stmt:level`), Guest edits `keys`'s `.reverb(2)` -> `.reverb(4)`
            h.editReplace(h.hostPeerId, 'level += 0.5', 'level += 1');
            h.editReplace('peer-guest', '.reverb(2)', '.reverb(4)');
            expect(h.claimOwners()).toEqual({
                'stmt:level': h.hostPeerId,
                'track:keys::reverb.0': 'peer-guest',
            });

            // Guest presses Cmd+Enter -> applies ONLY `.reverb(4)`, keeping Host's `stmt:level` edit dirty!
            const guestRun = h.runPlayback('peer-guest', 'claimed');
            expect(guestRun.kind).toBe('run');
            if (guestRun.kind === 'run') {
                expect(guestRun.source).toContain('.reverb(4)');
                expect(guestRun.source).toContain('level += 0.5');
            }
            expect(h.claimOwners()).toEqual({
                'stmt:level': h.hostPeerId,
            });

            // Host presses Cmd+Enter -> applies `stmt:level` (`level += 1`) cleanly!
            const hostRun = h.runPlayback(h.hostPeerId, 'claimed');
            expect(hostRun.kind).toBe('run');
            if (hostRun.kind === 'run') {
                expect(hostRun.source).toContain('.reverb(4)');
                expect(hostRun.source).toContain('level += 1');
            }
            expect(h.claimOwners()).toEqual({});
        } finally {
            h.dispose();
        }
    });

    it('preserves explicit takeover and manual release across subsequent edits', () => {
        const patch = [
            "keys: $enosc('c', { crossFm: 2, fold: 8 }).reverb(2)",
            "bass: $sine('c2')",
        ].join('\n');
        const h = createHarness(patch);
        try {
            h.runPlayback(h.hostPeerId);

            // Guest edits `.reverb(2)` -> `.reverb(4)`
            h.editReplace('peer-guest', '.reverb(2)', '.reverb(4)');
            expect(h.claimOwners()).toEqual({
                'track:keys::reverb.0': 'peer-guest',
            });

            // Host explicitly takes over `track:keys` and notifies tracker
            h.claims.claim(
                h.filePath,
                'track:keys',
                h.hostPeerId,
                'explicit',
                true,
            );
            h.tracker.onClaimOverridden(
                h.filePath,
                'track:keys',
                h.docs.getContent(h.filePath),
                h.playback.getCommittedSlotSources(h.filePath),
                (rel) => h.docs.resolveRelativePosition(h.filePath, rel),
            );

            // Editing an unrelated track OR editing inside `keys` must NOT hand reverb back to Guest
            h.editReplace('peer-guest', "$sine('c2')", "$sine('d2')");
            expect(h.claimOwners()).toEqual({
                'track:bass::sine.0': 'peer-guest',
                'track:keys': h.hostPeerId,
            });
            h.editReplace(h.hostPeerId, 'crossFm: 2', 'crossFm: 3');
            expect(h.claimOwners()).toEqual({
                'track:bass::sine.0': 'peer-guest',
                'track:keys': h.hostPeerId,
            });

            // Guest manually releases `track:bass::sine.0`; subsequent Host edit must NOT resurrect it
            h.claims.release(h.filePath, 'track:bass::sine.0', 'peer-guest');
            h.tracker.onClaimOverridden(
                h.filePath,
                'track:bass::sine.0',
                h.docs.getContent(h.filePath),
                h.playback.getCommittedSlotSources(h.filePath),
                (rel) => h.docs.resolveRelativePosition(h.filePath, rel),
            );
            h.editReplace(h.hostPeerId, 'fold: 8', 'fold: 9');
            expect(h.claimOwners()).toEqual({
                'track:keys': h.hostPeerId,
            });
        } finally {
            h.dispose();
        }
    });

    it('never assigns disconnected peer abandoned edits, new tracks, or deletions to another editor', () => {
        const patch = [
            "keys: $saw('c3').reverb(2)",
            "bass: $sine('c2')",
            "lead: $sine('e4')",
        ].join('\n');
        const h = createHarness(patch);
        try {
            h.runPlayback(h.hostPeerId);

            // Guest edits `keys`, adds `pad`, and deletes `lead`
            h.editReplace('peer-guest', '.reverb(2)', '.reverb(4)');
            h.editReplace(
                'peer-guest',
                "\nlead: $sine('e4')",
                "\npad: $saw('c4')",
            );
            expect(h.claimOwners()).toEqual({
                'track:keys::reverb.0': 'peer-guest',
                'track:lead::delete': 'peer-guest',
                'track:pad': 'peer-guest',
            });

            // Guest disconnects -> stamps and claims cleared
            h.tracker.onPeerDisconnected('peer-guest');
            h.claims.releaseAllForPeer('peer-guest');
            expect(h.claimOwners()).toEqual({});

            // Host edits ONLY `bass`: Host must NOT silently inherit Guest's abandoned changes!
            h.editReplace(h.hostPeerId, "$sine('c2')", "$sine('d2')");
            expect(h.claimOwners()).toEqual({
                'track:bass::sine.0': h.hostPeerId,
            });
        } finally {
            h.dispose();
        }
    });

    it('keeps adjacent half-open facets, EOF deletions, mini-notation spaces, and bulk formatting cleanly attributed', () => {
        const patch = [
            "keys: $saw('c2').delay(0.5)",
            'kick: $tr808.kick($`x ~`)',
        ].join('\n');
        const h = createHarness(patch);
        try {
            h.runPlayback(h.hostPeerId);

            // 1. Adjacent label facets: Host mutes `_keys:` while Guest adds routing `$2`
            h.editReplace(h.hostPeerId, 'keys:', '_keys:');
            h.editReplace('peer-guest', '_keys:', '_keys$2:');
            expect(h.claimOwners()).toEqual({
                'track:keys::routing': 'peer-guest',
                'track:keys::state': h.hostPeerId,
            });

            // 2. Mini-notation whitespace split (`x ~ x~` -> `x ~ x ~`) updates owner (last-editor-wins)
            h.editReplace(h.hostPeerId, '$`x ~`', '$`x ~ x~`');
            expect(h.claimOwners()['track:kick::tr808.kick.0']).toBe(
                h.hostPeerId,
            );
            h.editReplace('peer-guest', '$`x ~ x~`', '$`x ~ x ~`');
            expect(h.claimOwners()['track:kick::tr808.kick.0']).toBe(
                'peer-guest',
            );

            // 3. Bulk formatting replacement across the whole file (quote style + newline)
            //    must NOT steal either peer's dirty facets!
            const current = h.docs.getContent(h.filePath) ?? '';
            const reformatted = `${current.replace("'c2'", '"c2"')}\n`;
            h.editReplace('peer-guest', current, reformatted);
            expect(h.claimOwners()).toEqual({
                'track:keys::routing': 'peer-guest',
                'track:keys::state': h.hostPeerId,
                'track:kick::tr808.kick.0': 'peer-guest',
            });

            // 4. EOF deletion + in-place replacement: Guest deletes `.delay(0.5)` at EOF
            //    (Guest owns the deletion), then Host edits `'c2'` -> `'d2'` (Guest keeps
            //    `.delay` deletion), then Host replaces that slot with `.reverb(3)` (atomic
            //    1-to-1 replacement, last-editor-wins -> Host owns `track:keys::reverb`).
            const hEof = createHarness("keys: $saw('c2').delay(0.5)");
            try {
                hEof.runPlayback(hEof.hostPeerId);
                hEof.editReplace('peer-guest', '.delay(0.5)', '');
                expect(hEof.claimOwners()).toEqual({
                    'track:keys::delay': 'peer-guest',
                });
                hEof.editReplace(hEof.hostPeerId, "'c2'", "'d2'");
                expect(hEof.claimOwners()).toEqual({
                    'track:keys::delay': 'peer-guest',
                    'track:keys::saw.0': hEof.hostPeerId,
                });
                hEof.host.doc.transact(() => {
                    hEof.host.text.insert(hEof.host.text.length, '.reverb(3)');
                }, 'local');
                expect(hEof.claimOwners()).toEqual({
                    'track:keys::reverb': hEof.hostPeerId,
                    'track:keys::saw.0': hEof.hostPeerId,
                });
            } finally {
                hEof.dispose();
            }
        } finally {
            h.dispose();
        }
    });

    it('commits 3 peers editing the same track in all 6 commit orders without ever leaking uncommitted edits', () => {
        const orders: Array<
            Array<'peer-host' | 'peer-guest' | 'peer-guest-2'>
        > = [
            ['peer-host', 'peer-guest', 'peer-guest-2'],
            ['peer-host', 'peer-guest-2', 'peer-guest'],
            ['peer-guest', 'peer-host', 'peer-guest-2'],
            ['peer-guest', 'peer-guest-2', 'peer-host'],
            ['peer-guest-2', 'peer-host', 'peer-guest'],
            ['peer-guest-2', 'peer-guest', 'peer-host'],
        ];

        for (const order of orders) {
            const h = createHarness(USER_REPRO_PATCH);
            try {
                h.runPlayback(h.hostPeerId);
                // Peer 1 (host): edits crossFm:2 -> 3
                h.editReplace('peer-host', 'crossFm:2', 'crossFm:3');
                // Peer 2 (guest): edits fold:8 -> 9
                h.editReplace('peer-guest', 'fold:8', 'fold:9');
                // Peer 3 (guest2): edits reverb(2) -> reverb(5)
                h.editReplace('peer-guest-2', '.reverb(2)', '.reverb(5)');

                expect(h.claimOwners()).toEqual({
                    'track:keys::enosc.crossFm': 'peer-host',
                    'track:keys::enosc.fold': 'peer-guest',
                    'track:keys::reverb.0': 'peer-guest-2',
                });

                const expectedToken = {
                    'peer-host': { after: 'crossFm:3', before: 'crossFm:2' },
                    'peer-guest': { after: 'fold:9', before: 'fold:8' },
                    'peer-guest-2': {
                        after: '.reverb(5)',
                        before: '.reverb(2)',
                    },
                };
                const committedPeers = new Set<string>();

                for (const peerId of order) {
                    const cmd = h.runPlayback(peerId, 'claimed');
                    committedPeers.add(peerId);

                    for (const [pid, tok] of Object.entries(expectedToken)) {
                        if (committedPeers.has(pid)) {
                            expect(cmd.source).toContain(tok.after);
                        } else {
                            expect(cmd.source).toContain(tok.before);
                            expect(cmd.source).not.toContain(tok.after);
                        }
                    }

                    // Only uncommitted peers retain claims
                    const owners = Object.values(h.claimOwners());
                    expect(owners.includes(peerId)).toBe(false);
                    expect(owners.length).toBe(3 - committedPeers.size);
                }

                expect(h.claimOwners()).toEqual({});
            } finally {
                h.dispose();
            }
        }
    });

    it('enforces same-facet takeover isolation: former editor committing never applies the new owner edit', () => {
        const h = createHarness(USER_REPRO_PATCH);
        try {
            h.runPlayback(h.hostPeerId);
            // Host edits crossFm: 2 -> 3, then Guest takes over crossFm: 3 -> 7
            h.editReplace(h.hostPeerId, 'crossFm:2', 'crossFm:3');
            expect(h.claimOwners()['track:keys::enosc.crossFm']).toBe(
                h.hostPeerId,
            );

            h.editReplace('peer-guest', 'crossFm:3', 'crossFm:7');
            expect(h.claimOwners()['track:keys::enosc.crossFm']).toBe(
                'peer-guest',
            );

            // Host also edits reverb(2) -> reverb(4) and commits:
            // Must apply ONLY reverb(4), keeping crossFm:2 (NOT Guest's crossFm:7!)
            h.editReplace(h.hostPeerId, '.reverb(2)', '.reverb(4)');
            const cmd1 = h.runPlayback(h.hostPeerId, 'claimed');
            expect(cmd1.source).toContain('.reverb(4)');
            expect(cmd1.source).toContain('crossFm:2');
            expect(cmd1.source).not.toContain('crossFm:7');
            expect(h.claimOwners()).toEqual({
                'track:keys::enosc.crossFm': 'peer-guest',
            });

            // Guest reverts crossFm: 7 -> 2 -> claim auto-releases cleanly
            h.editReplace('peer-guest', 'crossFm:7', 'crossFm:2');
            expect(h.claimOwners()).toEqual({});
        } finally {
            h.dispose();
        }
    });

    it('attributes two adjacent chain methods appended by different peers independently', () => {
        const h = createHarness("arp: $saw('c3')");
        try {
            h.runPlayback(h.hostPeerId);
            // Host appends .lpf(900), Guest immediately appends .reverb(3) right beside it
            h.host.doc.transact(() => {
                h.host.text.insert(h.host.text.length, '.lpf(900)');
            }, 'local');
            h.guest.doc.transact(() => {
                h.guest.text.insert(h.guest.text.length, '.reverb(3)');
            }, 'local');

            expect(h.docs.getContent(h.filePath)).toBe(
                "arp: $saw('c3').lpf(900).reverb(3)",
            );
            expect(h.claimOwners()).toEqual({
                'track:arp::lpf': h.hostPeerId,
                'track:arp::reverb': 'peer-guest',
            });

            // Host commits -> ONLY .lpf(900) lands; .reverb(3) stays dirty for Guest
            const cmd1 = h.runPlayback(h.hostPeerId, 'claimed');
            expect(cmd1.source).toBe("arp: $saw('c3').lpf(900)");
            expect(h.claimOwners()).toEqual({
                'track:arp::reverb': 'peer-guest',
            });

            // Guest commits -> .reverb(3) lands on top of .lpf(900)
            const cmd2 = h.runPlayback('peer-guest', 'claimed');
            expect(cmd2.source).toBe("arp: $saw('c3').lpf(900).reverb(3)");
            expect(h.claimOwners()).toEqual({});
        } finally {
            h.dispose();
        }
    });

    it('updates a shared const without leaking another peer uncommitted facet on a dependent track', () => {
        const initial = [
            'const cutoff = 800',
            "lead: $saw('c4').lpf(cutoff).reverb(2)",
        ].join('\n');
        const h = createHarness(initial);
        try {
            h.runPlayback(h.hostPeerId);
            // Host updates const cutoff, Guest edits lead's .reverb(2) -> 5
            h.editReplace(h.hostPeerId, '800', '1200');
            h.editReplace('peer-guest', '.reverb(2)', '.reverb(5)');

            expect(h.claimOwners()).toEqual({
                'const:cutoff::body': h.hostPeerId,
                'track:lead::reverb.0': 'peer-guest',
            });

            // Host commits -> const cutoff updates to 1200, lead stays at .reverb(2)!
            const cmd1 = h.runPlayback(h.hostPeerId, 'claimed');
            expect(cmd1.source).toContain('const cutoff = 1200');
            expect(cmd1.source).toContain('.reverb(2)');
            expect(cmd1.source).not.toContain('.reverb(5)');
            expect(h.claimOwners()).toEqual({
                'track:lead::reverb.0': 'peer-guest',
            });

            // Guest commits -> .reverb(5) applies cleanly with const cutoff = 1200
            const cmd2 = h.runPlayback('peer-guest', 'claimed');
            expect(cmd2.source).toContain('const cutoff = 1200');
            expect(cmd2.source).toContain('.reverb(5)');
            expect(h.claimOwners()).toEqual({});
        } finally {
            h.dispose();
        }
    });

    it('lets Peer A commit a valid facet on one track while Peer B has a syntax-broken sibling track', () => {
        const initial = [
            "bass: $saw('c2').lpf(400)",
            "keys: $sine('e4').reverb(2)",
        ].join('\n');
        const h = createHarness(initial);
        try {
            h.runPlayback(h.hostPeerId);
            // Guest introduces a syntax error on `bass`
            h.editReplace('peer-guest', '.lpf(400)', '.lpf(');
            // Host edits `keys` reverb
            h.editReplace(h.hostPeerId, '.reverb(2)', '.reverb(5)');

            const cmd = h.runPlayback(h.hostPeerId, 'claimed');
            // `keys` updates cleanly; `bass` stays at its last good committed audio
            expect(cmd.source).toContain("bass: $saw('c2').lpf(400)");
            expect(cmd.source).toContain("keys: $sine('e4').reverb(5)");

            // Guest fixes `bass` -> Guest owns the fix, Host's claim is cleared
            h.editReplace('peer-guest', '.lpf(', '.lpf(900)');
            expect(h.claimOwners()).toEqual({
                'track:bass::lpf.0': 'peer-guest',
            });

            const cmd2 = h.runPlayback('peer-guest', 'claimed');
            expect(cmd2.source).toContain("bass: $saw('c2').lpf(900)");
            expect(cmd2.source).toContain("keys: $sine('e4').reverb(5)");
            expect(h.claimOwners()).toEqual({});
        } finally {
            h.dispose();
        }
    });

    it('releases only the undone facet when a peer partially undoes one of two edits', () => {
        const h = createHarness(USER_REPRO_PATCH);
        try {
            h.runPlayback(h.hostPeerId);
            h.host.undo.stopCapturing();
            h.editReplace(h.hostPeerId, 'crossFm:2', 'crossFm:3');
            h.host.undo.stopCapturing();
            h.editReplace(h.hostPeerId, 'fold:8', 'fold:9');

            expect(h.claimOwners()).toEqual({
                'track:keys::enosc.crossFm': h.hostPeerId,
                'track:keys::enosc.fold': h.hostPeerId,
            });

            // Undo only `fold:9` -> `fold` auto-releases, `crossFm` remains claimed
            h.host.undo.undo();
            expect(h.claimOwners()).toEqual({
                'track:keys::enosc.crossFm': h.hostPeerId,
            });
        } finally {
            h.dispose();
        }
    });

    it('attributes edits to two duplicate chain modules (.lpf(400).lpf(1200)) independently across both commit orders', () => {
        for (const commitFirst of ['peer-host', 'peer-guest'] as const) {
            const h = createHarness("lead: $saw('c3').lpf(400).lpf(1200)");
            try {
                h.runPlayback(h.hostPeerId);
                h.editReplace('peer-host', '400', '550');
                h.editReplace('peer-guest', '1200', '2400');

                const owners = h.claimOwners();
                expect(Object.keys(owners).length).toBe(2);
                expect(Object.values(owners).sort()).toEqual([
                    'peer-guest',
                    'peer-host',
                ]);

                const firstCmd = h.runPlayback(commitFirst, 'claimed');
                if (commitFirst === 'peer-host') {
                    expect(firstCmd.source).toBe(
                        "lead: $saw('c3').lpf(550).lpf(1200)",
                    );
                } else {
                    expect(firstCmd.source).toBe(
                        "lead: $saw('c3').lpf(400).lpf(2400)",
                    );
                }

                const secondPeer =
                    commitFirst === 'peer-host' ? 'peer-guest' : 'peer-host';
                const secondCmd = h.runPlayback(secondPeer, 'claimed');
                expect(secondCmd.source).toBe(
                    "lead: $saw('c3').lpf(550).lpf(2400)",
                );
                expect(h.claimOwners()).toEqual({});
            } finally {
                h.dispose();
            }
        }
    });

    it('commits track mute toggle by Peer A independently of param edit by Peer B on the same track', () => {
        const h = createHarness(USER_REPRO_PATCH);
        try {
            h.runPlayback(h.hostPeerId);
            // Host mutes keys: -> _keys:
            h.editReplace('peer-host', 'keys:', '_keys:');
            // Guest edits fold:8 -> fold:9
            h.editReplace('peer-guest', 'fold:8', 'fold:9');

            expect(h.claimOwners()).toEqual({
                'track:keys::enosc.fold': 'peer-guest',
                'track:keys::state': 'peer-host',
            });

            // Host commits -> track mutes while keeping fold:8
            const cmd1 = h.runPlayback('peer-host', 'claimed');
            expect(cmd1.source).toContain('_keys:');
            expect(cmd1.source).toContain('fold:8');
            expect(cmd1.source).not.toContain('fold:9');
            expect(h.claimOwners()).toEqual({
                'track:keys::enosc.fold': 'peer-guest',
            });

            // Guest commits -> fold:9 applies while staying muted
            const cmd2 = h.runPlayback('peer-guest', 'claimed');
            expect(cmd2.source).toContain('_keys:');
            expect(cmd2.source).toContain('fold:9');
            expect(h.claimOwners()).toEqual({});
        } finally {
            h.dispose();
        }
    });

    it('maintains exact ownership across interleaved char-by-char typing, backspace, and multi-round commits', () => {
        const initial = [
            "bass: $saw('c2').lpf(400, 1).reverb(2)",
            "lead: $sine('e4').gain(2).delay(0.2)",
        ].join('\n');
        const h = createHarness(initial);
        try {
            h.runPlayback(h.hostPeerId);

            // Interleave single-char edits across 3 peers on 2 tracks
            // Host edits bass cutoff 400 -> 850 one char at a time
            h.editReplace('peer-host', '400', '40');
            // Guest edits lead gain 2 -> 5
            h.editReplace('peer-guest', '.gain(2)', '.gain(5)');
            // Host finishes typing 40 -> 850
            h.editReplace('peer-host', '.lpf(40,', '.lpf(850,');
            // Guest 2 edits bass reverb 2 -> 6 AND lead delay 0.2 -> 0.45
            h.editReplace('peer-guest-2', '.reverb(2)', '.reverb(6)');
            h.editReplace('peer-guest-2', '.delay(0.2)', '.delay(0.45)');
            // Guest also edits bass resonance 1 -> 3
            h.editReplace('peer-guest', ', 1)', ', 3)');

            expect(h.claimOwners()).toEqual({
                'track:bass::lpf.0': 'peer-host',
                'track:bass::lpf.1': 'peer-guest',
                'track:bass::reverb.0': 'peer-guest-2',
                'track:lead::delay.time': 'peer-guest-2',
                'track:lead::gain.0': 'peer-guest',
            });

            // Round 1: Guest 2 commits -> ONLY reverb(6) and delay(0.45) land!
            const c1 = h.runPlayback('peer-guest-2', 'claimed');
            expect(c1.source).toContain('.lpf(400, 1).reverb(6)');
            expect(c1.source).toContain('.gain(2).delay(0.45)');
            expect(h.claimOwners()).toEqual({
                'track:bass::lpf.0': 'peer-host',
                'track:bass::lpf.1': 'peer-guest',
                'track:lead::gain.0': 'peer-guest',
            });

            // Round 2: Host commits -> ONLY lpf(850, ...) lands; Guest's res=3 & gain=5 stay pending
            const c2 = h.runPlayback('peer-host', 'claimed');
            expect(c2.source).toContain('.lpf(850, 1).reverb(6)');
            expect(c2.source).toContain('.gain(2).delay(0.45)');
            expect(h.claimOwners()).toEqual({
                'track:bass::lpf.1': 'peer-guest',
                'track:lead::gain.0': 'peer-guest',
            });

            // Round 3: Guest commits -> everything converges cleanly with zero claims left
            const c3 = h.runPlayback('peer-guest', 'claimed');
            expect(c3.source).toContain('.lpf(850, 3).reverb(6)');
            expect(c3.source).toContain('.gain(5).delay(0.45)');
            expect(h.claimOwners()).toEqual({});
        } finally {
            h.dispose();
        }
    });

    it('treats in-place method replacement (.lpf(400) -> .hpf(800)) as one atomic facet with last-editor-wins', () => {
        const h = createHarness("bass: $saw('c2').lpf(400).reverb(2)");
        try {
            h.runPlayback(h.hostPeerId);

            // Host swaps .lpf -> .hpf (single atomic modified facet, no separate -lpf removal)
            h.editReplace('peer-host', '.lpf(', '.hpf(');
            expect(h.claimOwners()).toEqual({
                'track:bass::hpf': 'peer-host',
            });

            // Guest edits cutoff 400 -> 800 inside the swapped .hpf(800):
            // last-editor-wins transfers the whole atomic .hpf(800) swap to Guest!
            h.editReplace('peer-guest', '400', '800');
            expect(h.claimOwners()).toEqual({
                'track:bass::hpf': 'peer-guest',
            });

            // Host edits reverb(2) -> 5 and commits:
            // Must apply ONLY reverb(5) and keep .lpf(400) intact (never 0 filters or 2 filters!)
            h.editReplace('peer-host', '.reverb(2)', '.reverb(5)');
            const c1 = h.runPlayback('peer-host', 'claimed');
            expect(c1.source).toBe("bass: $saw('c2').lpf(400).reverb(5)");
            expect(h.claimOwners()).toEqual({
                'track:bass::hpf': 'peer-guest',
            });

            // Guest commits -> swaps .lpf(400) -> .hpf(800) atomically while preserving reverb(5)
            const c2 = h.runPlayback('peer-guest', 'claimed');
            expect(c2.source).toBe("bass: $saw('c2').hpf(800).reverb(5)");
            expect(h.claimOwners()).toEqual({});
        } finally {
            h.dispose();
        }
    });
});
