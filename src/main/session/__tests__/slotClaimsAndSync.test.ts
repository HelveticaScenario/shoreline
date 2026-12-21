import { describe, expect, it, vi } from 'vitest';
import type { SessionPlaybackCommand } from '../../../shared/sessionTypes';
import { HostClaimStore } from '../hostClaims';
import { HostPlaybackController } from '../hostPlayback';
import { runPlayback, runPlaybackValidated } from './playbackRun';
import { makeBridge } from './sessionPeerDocs';

describe('HostClaimStore', () => {
    const owned = (...entries: [string, string][]) => new Map(entries);

    it('withholds each edit from everyone but its owner', () => {
        const store = new HostClaimStore();
        const others = (peerId: string) => [
            ...store.slotsClaimedByOthers('song.sl', peerId),
        ];
        const bass = owned(
            ['track:bass::state', 'a'],
            ['track:bass::lpf', 'b'],
        );
        expect(store.setSlot('song.sl', 'track:bass', bass)).toBe(true);
        expect(store.setSlot('song.sl', 'track:bass', bass)).toBe(false);
        expect(others('host')).toEqual([
            'track:bass::state',
            'track:bass::lpf',
        ]);
        expect(others('b')).toEqual(['track:bass::state']);

        expect(store.setSlot('song.sl', 'track:bass', owned())).toBe(true);
        expect(store.getSnapshot()).toEqual({});
    });

    it('follows file renames and deletions', () => {
        const store = new HostClaimStore();
        store.setSlot('songs/a.sl', 'track:bass', owned(['track:bass', 'a']));
        expect(store.remapPath('songs', 'sets')).toBe(true);
        expect(Object.keys(store.getSnapshot())).toEqual(['sets/a.sl']);
        expect(store.deletePath('sets')).toBe(true);
        expect(store.getSnapshot()).toEqual({});
    });

    it('clears every claim on stop, and those of other buffers on a switch', () => {
        const store = new HostClaimStore();
        store.setSlot('song.sl', 'track:bass', owned(['track:bass', 'a']));
        store.setSlot('other.sl', 'track:lead', owned(['track:lead', 'b']));
        expect(store.clearExcept('song.sl')).toBe(true);
        expect(Object.keys(store.getSnapshot())).toEqual(['song.sl']);
        expect(store.clearExcept(null)).toBe(true);
        expect(store.getSnapshot()).toEqual({});
    });
});

describe('HostPlaybackController per-slot deterministic sync', () => {
    it("a scoped run lands its own track and keeps another performer's broken track at what plays", () => {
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
        // A whole run plays the exact source text, comments included.
        expect(cmd1.source).toBe(v1);

        // Peer A is mid-edit in `bass:` while Peer B runs its `lead:` edit.
        const v2 = ['bass: $saw(', 'lead: $sine("g4")'].join('\n');
        const cmd2 = runPlayback(
            playback,
            'song.sl',
            v2,
            'NextBar',
            'peer-b',
            new Set(['track:bass']),
        );
        expect(cmd2.kind).toBe('run');
        if (cmd2.kind !== 'run') return;
        expect(cmd2.source).toContain('bass: $saw("c2")');
        expect(cmd2.source).toContain('lead: $sine("g4")');
    });

    it('leaves out the tracks other performers edited', () => {
        const playback = new HostPlaybackController(makeBridge(), vi.fn());

        const v1 = [
            'const root = "c2"',
            'bass: $saw(root)',
            'lead: $sine(root)',
        ].join('\n');
        runPlayback(playback, 'song.sl', v1, 'Immediate', 'host');

        // Peer B edits `lead:` and Peer A edits `bass:`, Peer B runs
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
            new Set(['track:bass']),
        );
        expect(scoped.kind).toBe('run');
        if (scoped.kind !== 'run') return;
        expect(scoped.source).toContain('bass: $saw(root)');
        expect(scoped.source).toContain('lead: $sine("a4")');
    });

    it('preserves Peer B committed track during Peer A scoped run even if Peer B temporarily deleted/renamed it', () => {
        const playback = new HostPlaybackController(makeBridge(), vi.fn());

        // Warm patch with bass + lead
        runPlayback(
            playback,
            'song.sl',
            'bass: $saw("c2")\nlead: $sine("e4")',
            'Immediate',
            'host',
        );

        // Peer B is mid-edit renaming `lead:` -> `pad:` while Peer A runs
        const scoped = runPlayback(
            playback,
            'song.sl',
            'bass: $saw("g2")\npad: $sine("e4")',
            'Immediate',
            'peer-a',
            new Set(['track:lead::delete', 'track:pad']),
        );
        expect(scoped.kind).toBe('run');
        if (scoped.kind !== 'run') return;
        expect(scoped.source).toContain('bass: $saw("g2")');
        expect(scoped.source).toContain('lead: $sine("e4")');
        expect(scoped.source).not.toContain('pad:');
    });

    it('refuses a run whose candidate fails validation, committing nothing, and clears prior buffer registry on switch', async () => {
        const bridge = makeBridge();
        bridge.validatePlaybackCandidate = async (_path, source) => {
            if (source.includes('typo')) {
                throw new Error('typo is not defined');
            }
            return {};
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

        await expect(
            runPlaybackValidated(
                playback,
                'song.sl',
                'bass: $saw(typo)\nlead: $sine("g4")',
                'Immediate',
                'host',
            ),
        ).rejects.toThrow(/typo is not defined/);
        expect(
            playback.getCommittedSlotSources('song.sl')?.get('track:lead'),
        ).toBe('lead: $sine("e4")');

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

        playback.finalizeRun('other.sl', 'Immediate', 'host', prepared);
        expect(playback.getCommittedSlotSources('song.sl')).toBeNull();
        expect(
            playback.getCommittedSlotSources('other.sl')?.has('track:pad'),
        ).toBe(true);
    });
});
