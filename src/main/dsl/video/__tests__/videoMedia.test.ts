import { describe, expect, it } from 'vitest';
import { runPatch } from '../../__tests__/runPatch';
import { exec } from './videoExec';

describe('$v media sources', () => {
    describe('image and video', () => {
        const wgslOf = (source: string) =>
            exec(source).video!.tracks[0].pass.wgsl;

        it('samples a workspace image at the coordinate being drawn', () => {
            const { video } = exec(`v: $v.image('/pictures/photo.png');`);
            expect(video!.sources).toEqual([
                { kind: 'image', path: 'pictures/photo.png' },
            ]);
            expect(video!.tracks[0].pass.wgsl).toContain(
                '@group(0) @binding(1) var tex_sampler: sampler;',
            );
            expect(video!.tracks[0].pass.wgsl).toContain(
                '@group(0) @binding(3) var tex_0: texture_2d<f32>;',
            );
            expect(video!.tracks[0].pass.wgsl).toContain(
                'video_source(tex_0, uv, 1)',
            );
        });

        it('shares a binding between uses of one file and numbers different files', () => {
            const { video } = exec(`
                const a = $v.image('/a.png');
                const b = $v.video('/b.mp4', { fit: 'contain' });
                v: $v.mix(a, b, 0.5).add($v.image('/a.png', { fit: 'stretch' }));
            `);
            expect(video!.sources).toEqual([
                { kind: 'image', path: 'a.png' },
                { kind: 'video', path: 'b.mp4' },
            ]);
            expect(video!.tracks[0].pass.wgsl).toContain(
                'video_source(tex_1, uv, 2)',
            );
            expect(video!.tracks[0].pass.wgsl).toContain(
                'video_source(tex_0, uv, 0)',
            );
        });

        it('gives a video its speed and loop points', () => {
            const { video } = exec(`
                v: $v.video('/a.mp4', { speed: 0.5, loop: [1, 2.5] });
            `);
            expect(video!.sources).toEqual([
                {
                    kind: 'video',
                    loopEnd: 2.5,
                    loopStart: 1,
                    path: 'a.mp4',
                    speed: 0.5,
                },
            ]);
        });

        it('leaves out settings that are the defaults', () => {
            const { video } = exec(`
                v: $v.video('/a.mp4', { speed: 1, loop: [0] });
            `);
            expect(video!.sources).toEqual([{ kind: 'video', path: 'a.mp4' }]);
        });

        it('loops from a start to the end of the file', () => {
            const { video } = exec(`v: $v.video('/a.mp4', { loop: [2] });`);
            expect(video!.sources).toEqual([
                { kind: 'video', loopStart: 2, path: 'a.mp4' },
            ]);
        });

        it('plays one file twice when the settings differ', () => {
            const { video } = exec(`
                v: $v.mix($v.video('/a.mp4'), $v.video('/a.mp4', { speed: 2 }), 0.5);
            `);
            expect(video!.sources).toHaveLength(2);
            const same = exec(`
                v: $v.mix($v.video('/a.mp4', { speed: 2 }), $v.video('/a.mp4', { speed: 2 }), 0.5);
            `);
            expect(same.video!.sources).toHaveLength(1);
        });

        it('rejects a speed or loop it cannot play', () => {
            for (const speed of ['-1', '17', "'fast'", 'NaN']) {
                expect(() =>
                    exec(`const v = $v.video('/a.mp4', { speed: ${speed} });`),
                ).toThrow(/\$v\.video: speed must be a number from 0 to 16/);
            }
            for (const loop of [
                '[2, 1]',
                '[1, 1]',
                '[-1]',
                '[]',
                '[0, 1, 2]',
                '3',
                "['a']",
            ]) {
                expect(() =>
                    exec(`const v = $v.video('/a.mp4', { loop: ${loop} });`),
                ).toThrow(
                    /\$v\.video: loop must be \[start\] or \[start, end\]/,
                );
            }
        });

        it('rejects speed and loop on an image', () => {
            expect(() =>
                exec(`const v = $v.image('/a.png', { speed: 2 });`),
            ).toThrow(/\$v\.image: speed and loop apply only to video/);
        });

        it('binds stored frames, audio history and media in the order the picture reads them', () => {
            const { video } = exec(`
                const late = $v.osc(4).frameDelay();
                const wave = $v.fromAudio($sine('110hz'));
                v: $v.image('/a.png').add(late.mult(0.9)).mult($v.hsv(wave));
            `);
            const { textures, wgsl } = video!.tracks[0].pass;
            expect(textures).toEqual([
                { index: 0, kind: 'source' },
                { key: 'late/1/1', kind: 'delay' },
                { kind: 'history', row: 0 },
            ]);
            expect(wgsl).toContain('@group(0) @binding(5) var tex_2');
            expect(wgsl).not.toContain('tex_3');
        });

        it('moves with the warps like any other pattern', () => {
            const wgsl = wgslOf(`v: $v.image('/a.png').kaleid(6);`);
            expect(wgsl).toMatch(
                /fn node0\(uv: vec2f\) -> vec4f \{\n    return video_source\(tex_0/,
            );
        });

        it('declares no media for a patch without any', () => {
            const wgsl = wgslOf(`v: $v.hsv(0.5);`);
            expect(wgsl).not.toContain('tex_0');
        });

        it('rejects a bad path, extension or fit', () => {
            expect(() => exec(`const v = $v.image(3);`)).toThrow(
                /\$v\.image: a file is a path starting with "\/" \(the workspace folder\), like '\/pictures\/photo\.png', got 3/,
            );
            expect(() =>
                exec(`const v = $v.image('pictures/photo.png');`),
            ).toThrow(/\$v\.image: a file is a path starting with "\/"/);
            for (const path of [
                '/../photo.png',
                '//photo.png',
                '/./photo.png',
                '/pictures//photo.png',
                '/pictures\\\\photo.png',
            ]) {
                expect(() => exec(`const v = $v.image('${path}');`)).toThrow(
                    /path must stay inside the workspace folder, with a plain name between each "\/"/,
                );
            }
            expect(() => exec(`const v = $v.image('/notes.txt');`)).toThrow(
                /"\/notes\.txt" must be one of \.png/,
            );
            expect(() => exec(`const v = $v.video('/clip.png');`)).toThrow(
                /\$v\.video: "\/clip\.png" must be one of \.mp4/,
            );
            expect(() =>
                exec(`const v = $v.image('/a.png', { fit: 'zoom' });`),
            ).toThrow(/\$v\.image: fit must be one of cover, contain, stretch/);
        });

        it('names a file the workspace does not have', () => {
            expect(() =>
                runPatch(`const v = $v.image('/missing.png');`, {
                    mediaExists: () => false,
                }),
            ).toThrow(
                /\$v\.image: no file "\/missing\.png" in the workspace folder/,
            );
        });
    });

    describe('video audio', () => {
        const audioModule = (source: string) => {
            const { patch } = exec(source) as unknown as {
                patch: {
                    modules: {
                        id: string;
                        moduleType: string;
                        params: Record<string, unknown>;
                    }[];
                };
            };
            return patch.modules.filter((m) => m.moduleType === '_mediaAudio');
        };

        it('plays the sound of a video as an audio signal', () => {
            const modules = audioModule(
                `out: $v.video('/clips/loop.mp4').audio;`,
            );
            expect(modules).toHaveLength(1);
            expect(modules[0].params.files).toMatchObject([
                {
                    channels: 2,
                    path: 'media:clips/loop.mp4',
                    type: 'wav_ref',
                },
            ]);
        });

        it.each([
            "$v.video('/clips/loop.mp4')",
            "$v.videoPlaylist(['/clips/loop.mp4', '/clips/mono.mp4'])",
        ])('knows the sound of %s is stereo', (call) => {
            const { video } = exec(`v: $v.scopeXY(${call}.audio);`);
            const [trace] = video!.scopes[0].traces;
            expect(trace.x).not.toBe(trace.y);
        });

        it('keeps the audio on what preview returns', () => {
            const modules = audioModule(
                `out: $v.video('/clips/loop.mp4', { loop: [1], fit: 'contain' }).preview().audio;`,
            );
            expect(modules).toHaveLength(1);
        });

        it('makes one player however often the audio is read', () => {
            const modules = audioModule(`
                const clip = $v.video('/clips/loop.mp4');
                out: clip.audio;
                out2: clip.audio;
            `);
            expect(modules).toHaveLength(1);
        });

        it('makes no player for a video whose audio is not read', () => {
            expect(audioModule(`v: $v.video('/clips/loop.mp4');`)).toHaveLength(
                0,
            );
        });

        it('plays at the speed and between the loop points of the video', () => {
            const [player] = audioModule(
                `out: $v.video('/clips/loop.mp4', { speed: 0.5, loop: [1, 2.5] }).audio;`,
            );
            expect(player.params).toMatchObject({
                loopEnd: 2.5,
                loopStart: 1,
                speed: 0.5,
            });
        });

        it('plays the whole track at normal speed by default', () => {
            const [player] = audioModule(
                `out: $v.video('/clips/loop.mp4').audio;`,
            );
            expect(player.params).toMatchObject({ loopStart: 0, speed: 1 });
            expect(player.params).not.toHaveProperty('loopEnd');
        });

        it('says so when a video has no sound', () => {
            expect(() =>
                exec(`out: $v.video('/clips/silent.mp4').audio;`),
            ).toThrow(
                /\$v\.video\(\.\.\.\)\.audio: "\/clips\/silent\.mp4" has no audio/,
            );
        });

        it('leaves a video without sound alone while its audio is unread', () => {
            expect(() =>
                exec(`v: $v.video('/clips/silent.mp4');`),
            ).not.toThrow();
        });

        it('gives only a video file an audio property', () => {
            const { video } = exec(`
                const camera = $v.camera();
                const image = $v.image('/pictures/a.png');
                const _ = (() => {
                    if (camera.audio !== undefined || image.audio !== undefined) {
                        throw new Error('has audio');
                    }
                })();
                v: image;
            `);
            expect(video).not.toBeNull();
        });

        it('keeps the audio after a chain is taken from the video, not on the chain', () => {
            const { video } = exec(`
                const clip = $v.video('/clips/loop.mp4');
                const _ = (() => {
                    if (clip.invert().audio !== undefined) throw new Error('chained audio');
                })();
                v: clip;
            `);
            expect(video).not.toBeNull();
        });
    });

    describe('video playhead', () => {
        const playheadModules = (source: string) => {
            const result = exec(source);
            return {
                modules: result.patch.modules.filter((m) =>
                    m.id.startsWith('__videoPlayhead_'),
                ),
                video: result.video,
            };
        };

        it('exposes the playback position in seconds as an f64 _videoPlayhead signal', () => {
            const { modules, video } = playheadModules(`
                const clip = $v.video('/clips/loop.mp4');
                v: clip;
                out: $sine(clip._playhead.mul(100));
            `);
            expect(video!.playheads).toEqual([
                { id: '__videoPlayhead_0', source: 0 },
            ]);
            expect(modules).toHaveLength(1);
            expect(modules[0].moduleType).toBe('_videoPlayhead');
            expect(modules[0].params).toMatchObject({ value: 0 });
        });

        it('initializes the playhead signal to loopStart when loop is set', () => {
            const { modules } = playheadModules(`
                const clip = $v.video('/clips/loop.mp4', { loop: [2.5, 5] });
                v: clip;
                const p = clip._playhead.scope();
            `);
            expect(modules).toHaveLength(1);
            expect(modules[0].params).toMatchObject({ value: 2.5 });
        });

        it('keeps _playhead on what preview returns', () => {
            const { video } = playheadModules(`
                const p = $v.video('/clips/loop.mp4').preview()._playhead.scope();
            `);
            expect(video!.playheads).toEqual([
                { id: '__videoPlayhead_0', source: 0 },
            ]);
        });

        it('shares one playhead signal across repeated reads and identical clips', () => {
            const { modules, video } = playheadModules(`
                const clip = $v.video('/clips/loop.mp4');
                v: clip;
                const p1 = clip._playhead.scope();
                const p2 = clip._playhead.scope();
                const p3 = $v.video('/clips/loop.mp4')._playhead.scope();
            `);
            expect(modules).toHaveLength(1);
            expect(video!.playheads).toHaveLength(1);
        });

        it('gives separate playhead signals when playback settings differ', () => {
            const { modules, video } = playheadModules(`
                const normal = $v.video('/clips/loop.mp4');
                const fast = $v.video('/clips/loop.mp4', { speed: 2 });
                v: $v.mix(normal, fast, 0.5);
                const p1 = normal._playhead.scope();
                const p2 = fast._playhead.scope();
            `);
            expect(modules).toHaveLength(2);
            expect(video!.playheads).toEqual([
                { id: '__videoPlayhead_0', source: 0 },
                { id: '__videoPlayhead_1', source: 1 },
            ]);
        });

        it('makes no playhead signal when _playhead is unread', () => {
            const { modules, video } = playheadModules(
                `v: $v.video('/clips/loop.mp4');`,
            );
            expect(modules).toHaveLength(0);
            expect(video!.playheads).toEqual([]);
        });

        it('works on a silent video that no label shows', () => {
            const { modules, video } = playheadModules(`
                out: $sine($v.video('/clips/silent.mp4')._playhead.mul(100));
            `);
            expect(modules).toHaveLength(1);
            expect(video).not.toBeNull();
            expect(video!.tracks).toEqual([]);
            expect(video!.sampledSourceCount).toBe(0);
            expect(video!.sources).toEqual([
                { kind: 'video', path: 'clips/silent.mp4' },
            ]);
            expect(video!.playheads).toEqual([
                { id: '__videoPlayhead_0', source: 0 },
            ]);
        });

        it('closes the loop: playhead drives video', () => {
            const { video } = playheadModules(`
                const clip = $v.video('/clips/loop.mp4');
                v: clip.hue(clip._playhead.mul(0.2));
            `);
            expect(video!.playheads).toEqual([
                { id: '__videoPlayhead_0', source: 0 },
            ]);
            expect(video!.uniforms.map((u) => u.kind)).toEqual(['tap']);
        });

        it('gives only a video file a _playhead property, not chains or other sources', () => {
            const { video } = exec(`
                const camera = $v.camera();
                const image = $v.image('/pictures/a.png');
                const clip = $v.video('/clips/loop.mp4');
                const _ = (() => {
                    if (
                        camera._playhead !== undefined ||
                        image._playhead !== undefined ||
                        clip.invert()._playhead !== undefined
                    ) {
                        throw new Error('unexpected _playhead');
                    }
                })();
                v: clip;
            `);
            expect(video).not.toBeNull();
        });
    });

    describe('video playlist', () => {
        const playlist = `$v.videoPlaylist(['/a.mp4', '/b.webm', '/a.mp4'], { speed: 0.5 })`;

        it('draws its files as one source, in order', () => {
            const { video } = exec(`v: ${playlist};`);
            expect(video!.sources).toEqual([
                {
                    kind: 'playlist',
                    path: '',
                    paths: ['a.mp4', 'b.webm', 'a.mp4'],
                    speed: 0.5,
                },
            ]);
            expect(video!.sampledSourceCount).toBe(1);
        });

        it('shares a source between uses of the same files in the same order', () => {
            const sources = (a: string, b: string) =>
                exec(
                    `v: $v.mix($v.videoPlaylist(${a}), $v.videoPlaylist(${b}), 0.5);`,
                ).video!.sources;
            expect(
                sources(`['/a.mp4', '/b.mp4']`, `['/a.mp4', '/b.mp4']`),
            ).toHaveLength(1);
            expect(
                sources(`['/a.mp4', '/b.mp4']`, `['/b.mp4', '/a.mp4']`),
            ).toHaveLength(2);
        });

        it('plays the sound of every file through one player', () => {
            const { patch } = exec(`out: ${playlist}.audio;`);
            const players = patch.modules.filter(
                (m) => m.moduleType === '_mediaAudio',
            );
            expect(players).toHaveLength(1);
            expect(players[0].params).toMatchObject({
                files: [
                    { path: 'media:a.mp4', type: 'wav_ref' },
                    { path: 'media:b.webm', type: 'wav_ref' },
                    { path: 'media:a.mp4', type: 'wav_ref' },
                ],
                loopStart: 0,
                speed: 0.5,
            });
        });

        it('makes its sound follow the picture only when the picture plays', () => {
            const sound = (source: string) => {
                const { patch, video } = exec(source);
                const { id, params } = patch.modules.find(
                    (m) => m.moduleType === '_mediaAudio',
                )!;
                return { id, params, sounds: video?.sounds };
            };
            const drawn = sound(`const p = ${playlist}; v: p; out: p.audio;`);
            expect(drawn.sounds).toEqual([{ id: drawn.id, source: 0 }]);
            expect(drawn.params.followsPicture).toBe(true);

            const alone = sound(`out: ${playlist}.audio;`);
            expect(alone.sounds).toBeUndefined();
            expect(alone.params).not.toHaveProperty('followsPicture');

            const single = sound(
                `const p = $v.video('/a.mp4'); v: p; out: p.audio;`,
            );
            expect(single.sounds).toEqual([]);
            expect(single.params).not.toHaveProperty('followsPicture');
        });

        it('gives its playhead, kept by preview', () => {
            const { video } = exec(
                `const p = ${playlist}.preview()._playhead.scope();`,
            );
            expect(video!.playheads).toEqual([
                { id: '__videoPlayhead_0', source: 0 },
            ]);
        });

        it.each([
            [`'/a.mp4'`, /paths must be a list of one or more files.*got \/a/],
            ['[]', /paths must be a list.*got an empty list/],
            ['[3]', /a file is a path starting with "\/"/],
            ['[,]', /a file is a path starting with "\/"/],
            [`['/a.mp4', '/b.png']`, /"\/b\.png" must be one of \.mp4/],
            [
                `['/a.mp4'], { speed: 17 }`,
                /speed must be a number from 0 to 16/,
            ],
            [`['/a.mp4'], { fit: 'zoom' }`, /fit must be one of/],
            [`['/a.mp4'], { loop: [1] }`, /loop applies only to \$v\.video/],
        ])('rejects %s', (args, message) => {
            const run = () => exec(`const v = $v.videoPlaylist(${args});`);
            expect(run).toThrow(message);
            expect(run).toThrow(/\$v\.videoPlaylist: /);
        });

        it('names the file that is missing or has no sound', () => {
            expect(() =>
                runPatch(`const v = $v.videoPlaylist(['/a.mp4', '/b.mp4']);`, {
                    mediaExists: (path) => path !== 'b.mp4',
                }),
            ).toThrow(
                /\$v\.videoPlaylist: no file "\/b\.mp4" in the workspace folder/,
            );
            expect(() =>
                exec(`out: $v.videoPlaylist(['/a.mp4', '/silent.mp4']).audio;`),
            ).toThrow(
                /\$v\.videoPlaylist\(\.\.\.\)\.audio: "\/silent\.mp4" has no audio/,
            );
        });
    });

    describe('camera and screen', () => {
        it('draws a camera as a color source with no file', () => {
            const { video } = exec(`v: $v.camera();`);
            expect(video!.sources).toEqual([{ kind: 'camera', path: '' }]);
            expect(video!.tracks[0].pass.wgsl).toContain(
                'video_source(tex_0, uv, 1)',
            );
        });

        it('chooses a camera by name and a display by number', () => {
            expect(
                exec(`v: $v.camera({ device: 'FaceTime' });`).video!.sources,
            ).toEqual([{ device: 'FaceTime', kind: 'camera', path: '' }]);
            expect(
                exec(`v: $v.screen({ display: 2 });`).video!.sources,
            ).toEqual([{ display: 2, kind: 'screen', path: '' }]);
            expect(exec(`v: $v.screen();`).video!.sources).toEqual([
                { kind: 'screen', path: '' },
            ]);
        });

        it('shares a source between uses of one camera and splits different ones', () => {
            const same = exec(`
                v: $v.mix($v.camera(), $v.camera({ fit: 'contain' }), 2.5);
            `);
            expect(same.video!.sources).toHaveLength(1);
            const different = exec(`
                v: $v.mix($v.camera({ device: 'a' }), $v.camera({ device: 'b' }), 2.5);
            `);
            expect(different.video!.sources).toHaveLength(2);
        });

        it('takes the fit option as images do', () => {
            expect(
                exec(`v: $v.camera({ fit: 'stretch' });`).video!.tracks[0].pass
                    .wgsl,
            ).toContain('video_source(tex_0, uv, 0)');
            expect(() => exec(`const v = $v.screen({ fit: 'zoom' });`)).toThrow(
                /\$v\.screen: fit must be one of cover, contain, stretch/,
            );
        });

        it('rejects a camera name or display that cannot be right', () => {
            expect(() => exec(`const v = $v.camera({ device: '' });`)).toThrow(
                /\$v\.camera: device must be part of a camera's name/,
            );
            expect(() => exec(`const v = $v.camera({ device: 3 });`)).toThrow(
                /\$v\.camera: device must be part of a camera's name/,
            );
            for (const display of ['0', '1.5', "'two'"]) {
                expect(() =>
                    exec(`const v = $v.screen({ display: ${display} });`),
                ).toThrow(/\$v\.screen: display must be a whole number from 1/);
            }
        });
    });

    describe('addresses', () => {
        it('loads only workspace files, never a network address', () => {
            for (const call of [
                `$v.image('https://example.com/a.png')`,
                `$v.video('http://a.example/b.mp4')`,
            ]) {
                expect(() => exec(`const v = ${call};`)).toThrow(
                    /\$v\.(image|video): https?:\/\/ addresses cannot be loaded; use a file in the workspace folder/,
                );
            }
        });

        it('refuses any other scheme the same way', () => {
            for (const url of [
                'rtsp://camera.local/stream',
                'ftp://files.example/a.png',
                'file:///etc/a.png',
            ]) {
                expect(() => exec(`const v = $v.image('${url}');`)).toThrow(
                    /\$v\.image: [a-z]+:\/\/ addresses cannot be loaded; use a file in the workspace folder/,
                );
            }
        });

        it('still keeps files inside the workspace', () => {
            expect(() =>
                exec(`const v = $v.video('/clips/../../a.mp4');`),
            ).toThrow(/must stay inside the workspace folder/);
        });
    });
});
