import { describe, expect, it, vi } from 'vitest';
import type { SessionPlaybackCommand } from '../../../shared/sessionTypes';
import { HostClaimStore } from '../hostClaims';
import { HostPlaybackController } from '../hostPlayback';
import { runPlayback, runPlaybackValidated } from './playbackRun';
import { makeBridge } from './sessionPeerDocs';

describe('HostClaimStore', () => {
    it('supports last-editor-wins auto-claim, explicit takeover, non-takeover guard, release, and disconnect cleanup', () => {
        const store = new HostClaimStore();

        // Peer A auto-claims track:bass
        expect(store.claim('song.sl', 'track:bass', 'peer-a', 'auto')).toEqual({
            changed: true,
            ok: true,
            ownerPeerId: 'peer-a',
        });

        // Non-takeover claim respects existing owner
        expect(
            store.claim('song.sl', 'track:bass', 'peer-b', 'explicit', false),
        ).toEqual({
            changed: false,
            ok: false,
            ownerPeerId: 'peer-a',
        });

        // Last editor wins on auto-claim
        expect(store.claim('song.sl', 'track:bass', 'peer-b', 'auto')).toEqual({
            changed: true,
            ok: true,
            ownerPeerId: 'peer-b',
        });

        // Host explicit takeover succeeds
        expect(
            store.claim('song.sl', 'track:bass', 'host', 'explicit', true),
        ).toEqual({
            changed: true,
            ok: true,
            ownerPeerId: 'host',
        });

        // Peer B claims track:lead, then disconnects -> automatically released
        expect(store.claim('song.sl', 'track:lead', 'peer-b', 'auto').ok).toBe(
            true,
        );
        expect(store.claimedSlotsForPeer('song.sl', 'peer-b')).toEqual([
            'track:lead',
        ]);
        expect(store.releaseAllForPeer('peer-b')).toBe(true);
        expect(store.claimedSlotsForPeer('song.sl', 'peer-b')).toEqual([]);
        expect(store.getSnapshot()['song.sl']?.['track:lead']).toBeUndefined();
        expect(store.getSnapshot()['song.sl']?.['track:bass']?.peerId).toBe(
            'host',
        );
    });

    it('remaps and deletes claims across file renames and deletions', () => {
        const store = new HostClaimStore();
        store.claim('songs/a.sl', 'track:bass', 'peer-a', 'explicit');

        expect(store.remapPath('songs', 'sets')).toBe(true);
        expect(store.claimedSlotsForPeer('sets/a.sl', 'peer-a')).toEqual([
            'track:bass',
        ]);

        expect(store.deletePath('sets')).toBe(true);
        expect(store.getSnapshot()).toEqual({});
    });

    it('supports concurrent sibling semantic facets on the same track and selective facet apply', () => {
        const store = new HostClaimStore();
        expect(
            store.claim('song.sl', 'track:kick::tr808.kick.0', 'peer-a', 'auto')
                .ok,
        ).toBe(true);
        expect(
            store.claim('song.sl', 'track:kick::state', 'peer-b', 'auto').ok,
        ).toBe(true);
        expect(
            store.claim(
                'song.sl',
                'track:kick::tr808.kick.tone',
                'peer-b',
                'auto',
            ).ok,
        ).toBe(true);

        // Both peers hold disjoint sibling facets simultaneously
        expect(store.claimedSlotsForPeer('song.sl', 'peer-a')).toEqual([
            'track:kick::tr808.kick.0',
        ]);
        expect(store.claimedSlotsForPeer('song.sl', 'peer-b')).toEqual([
            'track:kick::state',
            'track:kick::tr808.kick.tone',
        ]);

        const broadcasts: SessionPlaybackCommand[] = [];
        const playback = new HostPlaybackController(makeBridge(), (cmd) =>
            broadcasts.push(cmd),
        );
        const base =
            'kick: $tr808.kick($`x ~ x ~`, { tone: 0.5, decay: 0.4 }).track({ gain: 4 })';
        runPlayback(playback, 'song.sl', base, 'Immediate', 'host');

        const bothEdited =
            '_kick: $tr808.kick($`x ~ x x`, { tone: 0.85, decay: 0.4 }).track({ gain: 4 })';

        // Peer A applies ONLY their pattern facet -> mute & tone stay at committed values!
        const runA = runPlayback(
            playback,
            'song.sl',
            bothEdited,
            'Immediate',
            'peer-a',
            undefined,
            store.claimedSlotsForPeer('song.sl', 'peer-a'),
        );
        expect(runA.kind).toBe('run');
        if (runA.kind === 'run') {
            expect(runA.source).toBe(
                'kick: $tr808.kick($`x ~ x x`, { tone: 0.5, decay: 0.4 }).track({ gain: 4 })',
            );
        }
        // Auto-release releases ONLY Peer A's applied pattern facet
        store.releaseSlotsForPeer(
            'song.sl',
            'peer-a',
            playback.getLastCommittedSlotIds(),
        );
        expect(store.claimedSlotsForPeer('song.sl', 'peer-a')).toEqual([]);
        expect(store.claimedSlotsForPeer('song.sl', 'peer-b')).toEqual([
            'track:kick::state',
            'track:kick::tr808.kick.tone',
        ]);

        // Peer B now applies mute & tone on top of Peer A's already-committed pattern!
        const runB = runPlayback(
            playback,
            'song.sl',
            bothEdited,
            'Immediate',
            'peer-b',
            undefined,
            store.claimedSlotsForPeer('song.sl', 'peer-b'),
        );
        expect(runB.kind).toBe('run');
        if (runB.kind === 'run') {
            expect(runB.source).toBe(bothEdited);
        }
    });

    it('rejects invalid slotIds and prunes dead claims for deleted tracks', () => {
        const store = new HostClaimStore();
        expect(
            store.claim('song.sl', '__proto__', 'peer-a', 'explicit').ok,
        ).toBe(false);
        expect(
            store.claim('song.sl', 'bad slot!', 'peer-a', 'explicit').ok,
        ).toBe(false);
        expect(
            store.claim('song.sl', 'track:bass', 'peer-a', 'explicit').ok,
        ).toBe(true);
        expect(
            store.claim('song.sl', 'track:lead', 'peer-b', 'explicit').ok,
        ).toBe(true);

        expect(store.pruneBufferSlots('song.sl', new Set(['track:bass']))).toBe(
            true,
        );
        expect(store.getSnapshot()['song.sl']?.['track:lead']).toBeUndefined();
        expect(store.getSnapshot()['song.sl']?.['track:bass']?.peerId).toBe(
            'peer-a',
        );
    });
});

describe('HostPlaybackController per-slot deterministic sync', () => {
    it('broadcasts valid track updates while holding broken sibling tracks at their last committed snapshot', () => {
        const broadcasted: SessionPlaybackCommand[] = [];
        const playback = new HostPlaybackController(makeBridge(), (cmd) =>
            broadcasted.push(cmd),
        );

        const v1 = [
            '// intro comment',
            'bass: $saw("c2")',
            'lead: $sine("e4")',
        ].join('\n');
        const cmd1 = runPlayback(
            playback,
            'song.sl',
            v1,
            'Immediate',
            'peer-a',
        );
        expect(cmd1.kind).toBe('run');
        if (cmd1.kind !== 'run') return;
        // Full valid run preserves exact source text (comments & formatting intact)
        expect(cmd1.source).toBe(v1);

        // Peer A breaks `bass:` mid-edit while Peer B updates `lead:` to `"g4"`
        const v2 = ['bass: $saw(', 'lead: $sine("g4")'].join('\n');
        const cmd2 = runPlayback(playback, 'song.sl', v2, 'NextBar', 'peer-b');
        expect(cmd2.kind).toBe('run');
        if (cmd2.kind !== 'run') return;
        expect(cmd2.source).toContain('bass: $saw("c2")');
        expect(cmd2.source).toContain('lead: $sine("g4")');
        expect(cmd2.updatedSlots).toEqual(['track:lead']);
        expect(cmd2.staleSlots).toContain('track:bass');
    });

    it('applies only claimed targetSlotIds when scoped and blocks shared const updates if any dependent is errored', () => {
        const playback = new HostPlaybackController(makeBridge(), vi.fn());

        const v1 = [
            'const root = "c2"',
            'bass: $saw(root)',
            'lead: $sine(root)',
        ].join('\n');
        runPlayback(playback, 'song.sl', v1, 'Immediate', 'host');

        // Peer B edits `lead:` and Peer A edits `bass:`, Peer B runs scoped to `track:lead` only
        const v2 = [
            'const root = "c2"',
            'bass: $saw("d2")',
            'lead: $sine("a4")',
        ].join('\n');
        const scoped = runPlayback(
            playback,
            'song.sl',
            v2,
            'Immediate',
            'peer-b',
            undefined,
            ['track:lead'],
        );
        expect(scoped.kind).toBe('run');
        if (scoped.kind !== 'run') return;
        expect(scoped.source).toContain('bass: $saw(root)');
        expect(scoped.source).toContain('lead: $sine("a4")');
        expect(scoped.targetSlotIds).toEqual(['track:lead']);

        // Shared const `root` changes while `bass:` is mid-edit broken -> `root` update blocked!
        const v3 = [
            'const root = "g2"',
            'bass: $saw(',
            'lead: $sine(root)',
        ].join('\n');
        const blocked = runPlayback(
            playback,
            'song.sl',
            v3,
            'Immediate',
            'host',
        );
        expect(blocked.kind).toBe('run');
        if (blocked.kind !== 'run') return;
        expect(blocked.source).toContain('const root = "c2"');
        expect(blocked.staleSlots).toContain('const:root');
        expect(blocked.staleSlots).toContain('track:bass');
    });

    it('preserves Peer B committed track during Peer A scoped run even if Peer B temporarily deleted/renamed it, and rejects cold broken runs', () => {
        const playback = new HostPlaybackController(makeBridge(), vi.fn());

        // Cold run with only broken syntax throws cleanly instead of starting the clock
        expect(() =>
            runPlayback(
                playback,
                'broken.sl',
                'bass: $saw(',
                'Immediate',
                'host',
            ),
        ).toThrow(/no valid slots/);
        expect(playback.getClock().playing).toBe(false);

        // Warm patch with bass + lead
        runPlayback(
            playback,
            'song.sl',
            'bass: $saw("c2")\nlead: $sine("e4")',
            'Immediate',
            'host',
        );

        // Peer B is mid-edit renaming `lead:` -> `pad:` while Peer A runs scoped to `track:bass`
        const scoped = runPlayback(
            playback,
            'song.sl',
            'bass: $saw("g2")\npad: $sine("e4")',
            'Immediate',
            'peer-a',
            undefined,
            ['track:bass'],
        );
        expect(scoped.kind).toBe('run');
        if (scoped.kind !== 'run') return;
        expect(scoped.source).toContain('bass: $saw("g2")');
        expect(scoped.source).toContain('lead: $sine("e4")');
        expect(scoped.source).not.toContain('pad:');
    });

    it('isolates runtime/validation errors without committing broken slots or releasing claims, and clears prior buffer registry on switch', async () => {
        const bridge = makeBridge();
        bridge.validatePlaybackCandidate = async (_path, source) => {
            const errs = new Map<string, string>();
            if (source.includes('typo')) {
                errs.set('track:bass', 'typo is not defined');
            }
            return errs;
        };
        const playback = new HostPlaybackController(bridge, vi.fn());
        await runPlaybackValidated(
            playback,
            'song.sl',
            'bass: $saw("c2")\nlead: $sine("e4")',
            'Immediate',
            'host',
        );
        expect(playback.isPlayingBuffer('song.sl')).toBe(true);

        const partial = await runPlaybackValidated(
            playback,
            'song.sl',
            'bass: $saw(typo)\nlead: $sine("g4")',
            'Immediate',
            'host',
        );
        expect(partial.kind).toBe('run');
        if (partial.kind === 'run') {
            expect(partial.source).toContain('bass: $saw("c2")');
            expect(partial.source).toContain('lead: $sine("g4")');
            expect(partial.staleSlots).toContain('track:bass');
        }
        // Broken `track:bass` was NOT committed, so its claim is NOT in lastCommittedSlotIds
        expect(playback.getLastCommittedSlotIds()).not.toContain('track:bass');
        expect(playback.getLastCommittedSlotIds()).toContain('track:lead');

        // Switching to a different buffer clears `song.sl`'s committed registry
        await runPlaybackValidated(
            playback,
            'other.sl',
            'pad: $tri("c3")',
            'Immediate',
            'host',
        );
        expect(playback.isPlayingBuffer('other.sl')).toBe(true);
        expect(playback.isPlayingBuffer('song.sl')).toBe(false);
        expect(playback.getCommittedSlotSources('song.sl')).toBeNull();
    });

    it('keeps the playing buffer baseline until a run on another buffer commits', () => {
        const playback = new HostPlaybackController(makeBridge(), vi.fn());
        runPlayback(
            playback,
            'song.sl',
            'bass: $saw("c2")',
            'Immediate',
            'host',
        );

        const prepared = playback.prepareRun('other.sl', 'pad: $tri("c3")');
        expect(
            playback.getCommittedSlotSources('song.sl')?.has('track:bass'),
        ).toBe(true);
        expect(playback.getCommittedSlotSources('other.sl')).toBeNull();

        playback.finalizeRun(
            'other.sl',
            'Immediate',
            'host',
            undefined,
            undefined,
            prepared,
        );
        expect(playback.getCommittedSlotSources('song.sl')).toBeNull();
        expect(
            playback.getCommittedSlotSources('other.sl')?.has('track:pad'),
        ).toBe(true);
    });

    it('clears auto claims on stop while keeping explicit claims intact', () => {
        const store = new HostClaimStore();
        store.claim('song.sl', 'track:bass::saw.0', 'peer-a', 'auto');
        store.claim('song.sl', 'track:lead', 'peer-b', 'explicit');
        expect(store.clearAutoClaims()).toBe(true);
        expect(store.claimedSlotsForPeer('song.sl', 'peer-a')).toEqual([]);
        expect(store.claimedSlotsForPeer('song.sl', 'peer-b')).toEqual([
            'track:lead',
        ]);
    });
});
