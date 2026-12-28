import { describe, expect, it } from 'vitest';
import { runPatch } from '../../__tests__/runPatch';
import { exec } from './videoExec';

describe('$v media sources', () => {
    describe('image and video', () => {
        const wgslOf = (source: string) => exec(source).video!.screen!.wgsl;

        it('samples a workspace image at the coordinate being drawn', () => {
            const { video } = exec(
                `const v = $v.out($v.image('/pictures/photo.png'));`,
            );
            expect(video!.sources).toEqual([
                { kind: 'image', path: 'pictures/photo.png' },
            ]);
            expect(video!.screen!.wgsl).toContain(
                '@group(0) @binding(1) var tex_sampler: sampler;',
            );
            expect(video!.screen!.wgsl).toContain(
                '@group(0) @binding(2) var tex_0: texture_2d<f32>;',
            );
            expect(video!.screen!.wgsl).toContain('video_source(tex_0, uv, 1)');
        });

        it('shares a binding between uses of one file and numbers different files', () => {
            const { video } = exec(`
                const a = $v.image('/a.png');
                const b = $v.video('/b.mp4', { fit: 'contain' });
                const v = $v.out($v.mix(a, b, 0.5).add($v.image('/a.png', { fit: 'stretch' })));
            `);
            expect(video!.sources).toEqual([
                { kind: 'image', path: 'a.png' },
                { kind: 'video', path: 'b.mp4' },
            ]);
            expect(video!.screen!.wgsl).toContain('video_source(tex_1, uv, 2)');
            expect(video!.screen!.wgsl).toContain('video_source(tex_0, uv, 0)');
        });

        it('gives a video its speed and loop points', () => {
            const { video } = exec(`
                const v = $v.video('/a.mp4', { speed: 0.5, loop: [1, 2.5] }).out();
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
                const v = $v.video('/a.mp4', { speed: 1, loop: [0] }).out();
            `);
            expect(video!.sources).toEqual([{ kind: 'video', path: 'a.mp4' }]);
        });

        it('loops from a start to the end of the file', () => {
            const { video } = exec(
                `const v = $v.video('/a.mp4', { loop: [2] }).out();`,
            );
            expect(video!.sources).toEqual([
                { kind: 'video', loopStart: 2, path: 'a.mp4' },
            ]);
        });

        it('plays one file twice when the settings differ', () => {
            const { video } = exec(`
                const v = $v.mix($v.video('/a.mp4'), $v.video('/a.mp4', { speed: 2 }), 0.5).out();
            `);
            expect(video!.sources).toHaveLength(2);
            const same = exec(`
                const v = $v.mix($v.video('/a.mp4', { speed: 2 }), $v.video('/a.mp4', { speed: 2 }), 0.5).out();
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
                const trail = $v.buffer();
                const wave = $v.fromAudio($sine('110hz'));
                const v = $v.image('/a.png').add(trail.read().mult(0.9)).write(trail).mult($v.hsv(wave)).out();
            `);
            const { textures, wgsl } = video!.screen!;
            expect(textures).toEqual([
                { kind: 'history', row: 0 },
                { index: 0, kind: 'source' },
                { key: 'trail/1/1', kind: 'delay' },
            ]);
            expect(wgsl).toContain('@group(0) @binding(4) var tex_2');
            expect(wgsl).not.toContain('tex_3');
        });

        it('moves with the warps like any other pattern', () => {
            const wgsl = wgslOf(
                `const v = $v.image('/a.png').kaleid(6).out();`,
            );
            expect(wgsl).toMatch(
                /fn node0\(uv: vec2f\) -> vec4f \{\n    return video_source\(tex_0/,
            );
        });

        it('declares no media for a patch without any', () => {
            const wgsl = wgslOf(`const v = $v.out($v.hsv(0.5));`);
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
            expect(modules[0].params.wav).toMatchObject({
                channels: 2,
                path: 'media:clips/loop.mp4',
                type: 'wav_ref',
            });
        });

        it('keeps the audio on what out returns', () => {
            const modules = audioModule(
                `out: $v.video('/clips/loop.mp4', { loop: [1], fit: 'contain' }).out().audio;`,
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
            expect(
                audioModule(`const v = $v.video('/clips/loop.mp4').out();`),
            ).toHaveLength(0);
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
                exec(`const v = $v.video('/clips/silent.mp4').out();`),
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
                const v = $v.out(image);
            `);
            expect(video).not.toBeNull();
        });

        it('keeps the audio after a chain is taken from the video, not on the chain', () => {
            const { video } = exec(`
                const clip = $v.video('/clips/loop.mp4');
                const _ = (() => {
                    if (clip.invert().audio !== undefined) throw new Error('chained audio');
                })();
                const v = $v.out(clip);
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
                const v = clip.out();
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
                const v = clip.out();
                const p = clip._playhead.scope();
            `);
            expect(modules).toHaveLength(1);
            expect(modules[0].params).toMatchObject({ value: 2.5 });
        });

        it('keeps _playhead on what out and preview return', () => {
            const { video } = playheadModules(`
                const p = $v.video('/clips/loop.mp4').preview().out()._playhead.scope();
            `);
            expect(video!.playheads).toEqual([
                { id: '__videoPlayhead_0', source: 0 },
            ]);
        });

        it('shares one playhead signal across repeated reads and identical clips', () => {
            const { modules, video } = playheadModules(`
                const clip = $v.video('/clips/loop.mp4');
                const v = clip.out();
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
                const v = $v.mix(normal, fast, 0.5).out();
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
                `const v = $v.video('/clips/loop.mp4').out();`,
            );
            expect(modules).toHaveLength(0);
            expect(video!.playheads).toEqual([]);
        });

        it('works on a silent video and without $v.out', () => {
            const { modules, video } = playheadModules(`
                out: $sine($v.video('/clips/silent.mp4')._playhead.mul(100));
            `);
            expect(modules).toHaveLength(1);
            expect(video).not.toBeNull();
            expect(video!.screen).toBeNull();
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
                const v = clip.hue(clip._playhead.mul(0.2)).out();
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
                const v = $v.out(clip);
            `);
            expect(video).not.toBeNull();
        });
    });

    describe('camera and screen', () => {
        it('draws a camera as a color source with no file', () => {
            const { video } = exec(`const v = $v.camera().out();`);
            expect(video!.sources).toEqual([{ kind: 'camera', path: '' }]);
            expect(video!.screen!.wgsl).toContain('video_source(tex_0, uv, 1)');
        });

        it('chooses a camera by name and a display by number', () => {
            expect(
                exec(`const v = $v.camera({ device: 'FaceTime' }).out();`)
                    .video!.sources,
            ).toEqual([{ device: 'FaceTime', kind: 'camera', path: '' }]);
            expect(
                exec(`const v = $v.screen({ display: 2 }).out();`).video!
                    .sources,
            ).toEqual([{ display: 2, kind: 'screen', path: '' }]);
            expect(exec(`const v = $v.screen().out();`).video!.sources).toEqual(
                [{ kind: 'screen', path: '' }],
            );
        });

        it('shares a source between uses of one camera and splits different ones', () => {
            const same = exec(`
                const v = $v.mix($v.camera(), $v.camera({ fit: 'contain' }), 2.5).out();
            `);
            expect(same.video!.sources).toHaveLength(1);
            const different = exec(`
                const v = $v.mix($v.camera({ device: 'a' }), $v.camera({ device: 'b' }), 2.5).out();
            `);
            expect(different.video!.sources).toHaveLength(2);
        });

        it('takes the fit option as images do', () => {
            expect(
                exec(`const v = $v.camera({ fit: 'stretch' }).out();`).video!
                    .screen!.wgsl,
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
