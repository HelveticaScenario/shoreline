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

describe('HostPlaybackController', () => {
    it('plays the exact text of a whole run, comments included', () => {
        const playback = new HostPlaybackController(
            makeBridge(),
            vi.fn(),
            vi.fn(),
        );
        const source = '// intro comment\nbass: $saw("c2")';
        expect(
            runPlayback(playback, 'song.sl', source, 'Immediate', 'peer-a'),
        ).toMatchObject({ kind: 'run', source });
    });

    it('refuses a run that fails validation, which changes nothing', async () => {
        const bridge = makeBridge();
        bridge.validatePlaybackCandidate = async (_path, source) => {
            if (source.includes('typo')) {
                throw new Error('typo is not defined');
            }
            return {};
        };
        const playback = new HostPlaybackController(bridge, vi.fn(), vi.fn());
        const source = 'bass: $saw("c2")\nlead: $sine("e4")';
        await runPlaybackValidated(
            playback,
            'song.sl',
            source,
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
        expect(playback.playingSource('song.sl')).toBe(source);
    });

    it('plays one buffer until a run of another takes over', () => {
        const playback = new HostPlaybackController(
            makeBridge(),
            vi.fn(),
            vi.fn(),
        );
        const song = 'bass: $saw("c2")';
        const other = 'pad: $tri("c3")';
        const playing = () =>
            ['song.sl', 'other.sl'].map((path) => playback.playingSource(path));
        runPlayback(playback, 'song.sl', song, 'Immediate', 'host');

        const run = playback.expectRun('other.sl');
        run.plays(other);
        expect(playing()).toEqual([song, null]);

        playback.finalizeRun(run, 'Immediate', 'host');
        expect(playing()).toEqual([null, other]);
    });
});
