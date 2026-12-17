/** WAV paths load as references to the file, and $wavMeta reads the file. */

import { describe, expect, test } from 'vitest';
import { runPatch } from './runPatch';
import { findModules } from './patchQueries';

describe('WAV paths and $wavMeta', () => {
    const loadKnownWav = (path: string) => ({
        channels: path === '/wavs/kick.wav' ? 1 : 2,
        frameCount: 1000,
        path,
        sampleRate: 44100,
        duration: 1000 / 44100,
        bitDepth: 16,
        pitch: path === '/wavs/kick.wav' ? 0.0 : null,
        playback: path === '/wavs/kick.wav' ? 'one-shot' : null,
        bpm: null,
        beats: null,
        timeSignature: null,
        loops: [],
        cuePoints: [],
        mtime: 1_700_000_000_000,
    });

    function execWithWavs(source: string) {
        return runPatch(source, {
            loaders: { wav: loadKnownWav },
        });
    }

    test("a wav path becomes a wav_ref carrying the file's channels", () => {
        const result = execWithWavs("out: $sampler('/wavs/kick.wav', 5)");
        const sampler = findModules(result.patch, '$sampler');
        expect(sampler.length).toBe(1);
        expect(sampler[0].params.wav).toEqual({
            type: 'wav_ref',
            path: '/wavs/kick.wav',
            channels: 1,
            mtime: 1_700_000_000_000,
        });
    });

    test('a wav path in the config object is loaded too', () => {
        const result = execWithWavs(
            "out: $sampler(undefined, 5, { wav: '/samples/loop.wav' })",
        );
        expect(
            findModules(result.patch, '$sampler')[0].params.wav,
        ).toMatchObject({ path: '/samples/loop.wav', channels: 2 });
    });

    test.each([
        ['a path without a leading slash', "'wavs/kick.wav'"],
        ['a number', '3'],
        ['a missing wav', 'undefined'],
    ])('%s is refused, naming the module', (_label, arg) => {
        expect(() => execWithWavs(`out: $sampler(${arg}, 5)`)).toThrow(
            /\$sampler: a file is a path starting with "\/"/,
        );
    });

    test('a built-in table loads by its builtin/ path', () => {
        const result = execWithWavs(
            "out: $wavetable('c3', 'builtin/tables/mi/organ.wav')",
        );
        expect(
            findModules(result.patch, '$wavetable')[0].params.wav,
        ).toMatchObject({
            type: 'wav_ref',
            path: 'builtin/tables/mi/organ.wav',
        });
    });

    test('a builtin/ path naming no bundled file is refused', () => {
        expect(() =>
            execWithWavs("out: $wavetable('c3', 'builtin/tables/nope.wav')"),
        ).toThrow(/\$wavetable: no built-in file "builtin\/tables\/nope.wav"/);
    });

    test('a bad path names a built-in file as another choice', () => {
        expect(() => execWithWavs("out: $sampler('kick.wav', 5)")).toThrow(
            /or a built-in file like 'builtin\/tables\/mi\/harmonics.wav'/,
        );
    });

    test('a load failure reaches the patch error', () => {
        expect(() =>
            runPatch("out: $sampler('/wavs/snare.wav', 5)", {
                loaders: {
                    wav: (path: string) => {
                        throw new Error(
                            `no file ${path} in the workspace folder`,
                        );
                    },
                },
            }),
        ).toThrow(/no file \/wavs\/snare.wav in the workspace folder/);
    });

    test('$sampler with speed param produces correct patch', () => {
        const result = execWithWavs(
            'out: $sampler("/wavs/kick.wav", $pulse("4hz"), { speed: 0.5 })',
        );
        const sampler = findModules(result.patch, '$sampler');
        expect(sampler.length).toBe(1);
        expect(sampler[0].params.wav).toMatchObject({
            type: 'wav_ref',
            path: '/wavs/kick.wav',
            channels: 1,
        });
        expect(sampler[0].params.speed).toBe(0.5);
    });

    test('$sampler plays a stereo wav as one stereo lane', () => {
        const result = execWithWavs(
            'out: $sampler("/wavs/tables/boom.wav", $pulse("2hz")).scope()',
        );
        expect(
            findModules(result.patch, '$sampler')[0].params.wav.channels,
        ).toBe(2);
        // One stereo lane, so the scope draws both sides.
        expect(result.patch.scopes[0].lanes).toMatchObject([
            { lane: 0 },
            { lane: 0, side: 1 },
        ]);
    });

    test('$sampler plays a mono wav as one mono lane', () => {
        const result = execWithWavs(
            'out: $sampler("/wavs/kick.wav", $pulse("2hz")).scope()',
        );
        expect(result.patch.scopes[0].lanes).toMatchObject([{ lane: 0 }]);
    });

    test('what reads a stereo file player carries both sides', () => {
        const result = execWithWavs(
            'out: $sampler("/wavs/tables/boom.wav", $pulse("2hz")).lpf("c5").scope()',
        );
        expect(result.patch.scopes[0].lanes).toMatchObject([
            { lane: 0 },
            { lane: 0, side: 1 },
        ]);
    });

    test('$sampler chained with amp and scope', () => {
        const result = execWithWavs(
            'out: $sampler("/wavs/kick.wav", $pulse("4hz")).amp(0.5).scope()',
        );
        const sampler = findModules(result.patch, '$sampler');
        expect(sampler.length).toBe(1);
        expect(result.patch.scopes.length).toBeGreaterThan(0);
    });

    test('$wavMeta returns every field of the file', () => {
        const result = runPatch(
            `const m = $wavMeta('/wavs/loop.wav')
            if (JSON.stringify(m) !== ${JSON.stringify(
                JSON.stringify({
                    path: '/wavs/loop.wav',
                    channels: 1,
                    sampleRate: 44100,
                    frameCount: 44100,
                    duration: 1,
                    bitDepth: 24,
                    pitch: 0.75,
                    playback: 'loop',
                    bpm: 120,
                    beats: 4,
                    timeSignature: { num: 4, den: 4 },
                    loops: [{ type: 'forward', start: 0, end: 0.5 }],
                    cuePoints: [{ position: 0.5, label: 'Middle' }],
                }),
            )}) throw new Error('unexpected meta: ' + JSON.stringify(m))
            out: $sine(0)`,
            {
                loaders: {
                    wav: (path: string) => ({
                        channels: 1,
                        frameCount: 44100,
                        path,
                        sampleRate: 44100,
                        duration: 1.0,
                        bitDepth: 24,
                        pitch: 0.75,
                        playback: 'loop',
                        bpm: 120.0,
                        beats: 4,
                        timeSignature: { num: 4, den: 4 },
                        loops: [{ loopType: 'forward', start: 0.0, end: 0.5 }],
                        cuePoints: [{ position: 0.5, label: 'Middle' }],
                        mtime: 1_700_000_000_000,
                    }),
                },
            },
        );
        expect(findModules(result.patch, '$sine').length).toBe(1);
        expect(findModules(result.patch, '$sampler').length).toBe(0);
    });

    test('$wavMeta refuses a path without a leading slash', () => {
        expect(() => execWithWavs("$wavMeta('kick.wav')")).toThrow(
            /\$wavMeta: a file is a path starting with "\/"/,
        );
    });
});
