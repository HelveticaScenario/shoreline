import { describe, expect, it } from 'vitest';
import { extractPreloadAssetTargets } from '../preloadAssetTargets';

describe('extractPreloadAssetTargets', () => {
    it('extracts deduped preload targets for workspace wavs, drawings, videos, and builtins while rejecting traversal', () => {
        const src = [
            "a: $sampler('/wavs/long.wav', 5)",
            "b: $sampler('/wavs/long.wav', 5)",
            "c: $sampler('builtin/breaks/amen.wav', 5)",
            "d: $v.scopeXY($svg('/drawings/logo.svg', $ramp('10hz')))",
            "e: $v.video('/clips/film.mp4').audio",
            "const bad = '/../escape.wav'",
            "const note = 'c4'",
        ].join('\n');
        expect(extractPreloadAssetTargets(src)).toEqual([
            { kind: 'wav', path: '/wavs/long.wav' },
            { kind: 'wav', path: 'builtin/breaks/amen.wav' },
            { blend: false, kind: 'drawing', path: '/drawings/logo.svg' },
            { kind: 'mediaAudio', path: 'clips/film.mp4' },
        ]);
    });

    it.each([
        ["$svg('/a.svg', p)", false],
        ["$svg('/a.svg', p, { frame: 1 })", false],
        ["$svg('/a.svg', p, { blend: true })", true],
        ["$svg('/a.svg', p, { blend: false })", false],
        ["$svg('/a.svg', p, { blend: smooth })", true],
        ["$svg('/a.svg', p); $svg('/b.svg', p, { blend: true })", false],
        ["$svg('/a.svg', p); $svg('/a.svg', p, { blend: true })", true],
        ["const f = '/a.svg'; $svg(f, p, { blend: true })", true],
        ["const f = '/a.svg'; $svg(f, p)", false],
        ["const o = { blend: true }; $svg('/a.svg', p, o)", true],
    ])(
        'preloads the in-betweens of a drawing only when it is blended: %s',
        (src, blend) => {
            expect(extractPreloadAssetTargets(src)).toContainEqual({
                blend,
                kind: 'drawing',
                path: '/a.svg',
            });
        },
    );

    it.each([
        ["bg: $v.video('/a.mp4')", false],
        ["$v.video('/a.mp4').audio", true],
        ["const clip = $v.video('/a.mp4'); clip.audio", true],
        ["const f = '/a.mp4'; const clip = $v.video(f); clip.audio", true],
        ["const { audio } = $v.video('/a.mp4')", true],
        ["a: $scope(clip := $v.video('/a.mp4')).mul(clip.audio)", true],
        ["$v.video('/a.mp4'); $v.video('/b.mp4').audio", false],
        ["$v.videoPlaylist(['/a.mp4', '/b.mp4'])", false],
        ["$v.videoPlaylist(['/b.mp4', '/a.mp4']).audio", true],
        ["$v.video('/a.mp4'); $v.videoPlaylist(['/b.mp4']).audio", false],
        ["const l = ['/a.mp4']; $v.videoPlaylist(l).audio", true],
        ["$v.video('/a.mp4'); $v.videoPlaylist([...l]).audio", true],
        // Which video a list entry holds is only known while the patch runs.
        ["const clips = [$v.video('/a.mp4')]; clips[0].audio", true],
    ])(
        'decodes the sound of a video only where it is read: %s',
        (src, heard) => {
            expect(
                extractPreloadAssetTargets(src).some(
                    (t) => t.kind === 'mediaAudio' && t.path === 'a.mp4',
                ),
            ).toBe(heard);
        },
    );

    it('adds the files a run reads whose paths the patch works out', () => {
        const file = { sha256: 'a'.repeat(64), size: 1 };
        expect(
            extractPreloadAssetTargets("k: $sampler('/wavs/' + name, 5)", [
                { ...file, kind: 'wav', path: 'wavs/kick.wav' },
                { ...file, kind: 'video', path: 'clips/film.mp4' },
            ]),
        ).toEqual([{ kind: 'wav', path: '/wavs/kick.wav' }]);
    });
});
