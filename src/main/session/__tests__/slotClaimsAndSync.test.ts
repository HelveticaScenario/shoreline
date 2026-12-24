import { describe, expect, it, vi } from 'vitest';
import { HostClaimStore } from '../hostClaims';
import { HostPlaybackController } from '../hostPlayback';
import { runPlayback, runPlaybackValidated } from './playbackRun';
import { makeBridge } from './sessionPeerDocs';

describe('HostClaimStore', () => {
    const owned = (...entries: [string, string][]) => new Map(entries);

    it('tells when a claim is taken, changes hands or ends', () => {
        const store = new HostClaimStore();
        const claim = (peerId: string) =>
            store.set('song.sl', owned(['track:bass', peerId]));
        expect([claim('a'), claim('a'), claim('b')]).toEqual([
            true,
            false,
            true,
        ]);
        expect(store.getSnapshot()).toEqual({
            'song.sl': {
                'track:bass': { peerId: 'b', slotId: 'track:bass' },
            },
        });
        expect(store.set('song.sl', owned())).toBe(true);
        expect(store.getSnapshot()).toEqual({});
    });

    it('follows file renames and deletions', () => {
        const store = new HostClaimStore();
        store.set('songs/a.sl', owned(['track:bass', 'a']));
        expect(store.remapPath('songs', 'sets')).toBe(true);
        expect(Object.keys(store.getSnapshot())).toEqual(['sets/a.sl']);
        expect(store.deletePath('sets')).toBe(true);
        expect(store.getSnapshot()).toEqual({});
    });

    it('clears every claim on stop, and those of other buffers on a switch', () => {
        const store = new HostClaimStore();
        store.set('song.sl', owned(['track:bass', 'a']));
        store.set('other.sl', owned(['track:lead', 'b']));
        expect(store.clearExcept('song.sl')).toBe(true);
        expect(Object.keys(store.getSnapshot())).toEqual(['song.sl']);
        expect(store.clearExcept(null)).toBe(true);
        expect(store.getSnapshot()).toEqual({});
    });
});

describe('HostPlaybackController per-slot deterministic sync', () => {
    it('plays the exact text of a whole run, comments included', () => {
        const playback = new HostPlaybackController(makeBridge(), vi.fn());
        const source = '// intro comment\nbass: $saw("c2")';
        expect(
            runPlayback(playback, 'song.sl', source, 'Immediate', 'peer-a'),
        ).toMatchObject({ kind: 'run', source });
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
