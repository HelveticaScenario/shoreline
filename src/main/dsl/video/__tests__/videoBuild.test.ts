import { describe, expect, it } from 'vitest';
import { exec } from './videoExec';

const modulesOf = (source: string, type: string) =>
    exec(source).patch.modules.filter((m) => m.moduleType === type);

describe('$v graph building', () => {
    describe('pruning', () => {
        it('opens no media that the picture does not read', () => {
            const { video } = exec(`
                const cam = $v.camera();
                const img = $v.image('/a.png');
                v: $v.osc(10);
            `);
            expect(video!.sources).toEqual([]);
            expect(video!.tracks[0].pass.wgsl).not.toContain('src_');
        });

        it('numbers the media that are read from 0', () => {
            const { video } = exec(`
                const img = $v.image('/a.png');
                v: $v.image('/b.png');
            `);
            expect(video!.sources).toEqual([{ kind: 'image', path: 'b.png' }]);
            expect(video!.tracks[0].pass.wgsl).toContain(
                'var tex_0: texture_2d<f32>;',
            );
            expect(video!.tracks[0].pass.wgsl).not.toContain('tex_1');
        });

        it('publishes no tap and keeps no row for an unread fromAudio', () => {
            const source = `
                const unused = $v.fromAudio($sine('1hz'));
                v: $v.osc(10);
            `;
            expect(exec(source).video!.histories).toEqual([]);
            expect(modulesOf(source, '_videoTap')).toHaveLength(0);
        });

        it('numbers the rows that are read from 0', () => {
            const { video } = exec(`
                const lfo = $sine('1hz');
                const unused = $v.fromAudio(lfo, 0.5, { samples: 64 });
                v: $v.fromAudio(lfo, 0.5, { samples: 128 });
            `);
            expect(video!.histories).toEqual([
                { samples: 128, tap: 0, trigger: true },
            ]);
            expect(video!.tracks[0].pass.wgsl).toContain(
                'history_sample(tex_0, 0, ',
            );
        });

        it('publishes only the taps of signals the picture reads, numbered from 0', () => {
            const source = `
                const unused = $v.osc($sine('1hz'));
                v: $v.osc($saw('2hz'));
            `;
            const { video, patch } = exec(source);
            expect(video!.uniforms).toEqual([
                { kind: 'tap', slot: 0, tap: 0, value: 0 },
            ]);
            expect(video!.tracks[0].pass.wgsl).toContain('u.slots[0][0]');
            const taps = patch.modules.filter(
                (m) => m.moduleType === '_videoTap',
            );
            expect(taps).toHaveLength(1);
            expect(taps[0].params.slot).toBe(0);
            const saw = patch.modules.find((m) => m.moduleType === '$saw')!;
            expect(JSON.stringify(taps[0].params.input)).toContain(saw.id);
        });

        it('keeps only the controls the picture reads', () => {
            const { video } = exec(`
                const unused = $v.osc($slider('A', 1, 0, 2));
                v: $v.osc($slider('B', 1, 0, 2));
            `);
            expect(video!.uniforms).toEqual([
                {
                    kind: 'control',
                    slot: 0,
                    moduleId: '__slider_v/B',
                    value: 1,
                },
            ]);
        });

        it('publishes nothing for a patch without output or previews', () => {
            expect(
                modulesOf(`const v = $v.osc($sine('1hz'));`, '_videoTap'),
            ).toHaveLength(0);
        });

        it("plays a video's audio when the picture does not show the video", () => {
            const source = `
                const clip = $v.video('/a.mp4');
                out: clip.audio;
                v: $v.osc(10);
            `;
            expect(exec(source).video!.sources).toEqual([]);
            expect(modulesOf(source, '_mediaAudio')).toHaveLength(1);
        });

        it('keeps a shown video and its audio', () => {
            const source = `
                const clip = $v.video('/a.mp4');
                out: clip.audio;
                v: clip;
            `;
            expect(exec(source).video!.sources).toEqual([
                { kind: 'video', path: 'a.mp4' },
            ]);
            expect(modulesOf(source, '_mediaAudio')).toHaveLength(1);
        });

        it('keeps an unshown video source for _playhead after sampled sources without binding a GPU texture', () => {
            const { video } = exec(`
                const unused = $v.image('/unused.png');
                const clip = $v.video('/a.mp4');
                const p = clip._playhead.scope();
                v: $v.image('/shown.png');
            `);
            expect(video!.sources).toEqual([
                { kind: 'image', path: 'shown.png' },
                { kind: 'video', path: 'a.mp4' },
            ]);
            expect(video!.sampledSourceCount).toBe(1);
            expect(video!.playheads).toEqual([
                { id: '__videoPlayhead_0', source: 1 },
            ]);
            expect(video!.tracks[0].pass.wgsl).toContain(
                'var tex_0: texture_2d<f32>;',
            );
            expect(video!.tracks[0].pass.wgsl).not.toContain('tex_1');
        });
    });

    describe('textures', () => {
        const images = (count: number) =>
            `Array.from({ length: ${count} }, (_, i) => $v.image('/i' + i + '.png')).reduce((a, b) => $v.add(a, b))`;

        it('accepts 16 textures', () => {
            expect(() =>
                exec(`v: $v.add($v.frameDelay($v.osc(), 7), ${images(9)});`),
            ).not.toThrow();
        });

        it('rejects more than 16 textures and says what used them', () => {
            expect(() =>
                exec(`
                    const sound = $v.fromAudio($sine('1hz'));
                    v: $v.add($v.add($v.frameDelay(sound, 7), sound), ${images(9)});
                `),
            ).toThrow(
                /: track v reads 17 textures and can read at most 16: 7 stored frames, 1 audio history and 9 sources$/,
            );
            expect(() => exec(`v: $v.hue(${images(17)}, 0.1);`)).toThrow(
                /: track v reads 17 textures.*: 17 sources$/,
            );
        });

        it('counts the textures of each pass on its own, and names the one with too many', () => {
            expect(() =>
                exec(`
                    v: $v.hue(${images(16)}, 0.1);
                    const p = $v.preview($v.camera());
                `),
            ).not.toThrow();
            expect(() =>
                exec(`
                    v: $v.osc();
                    const p = $v.preview(${images(17)});
                `),
            ).toThrow(/: a preview reads 17 textures/);
            expect(() => exec(`const level = $v.toCV(${images(17)});`)).toThrow(
                /: \$v\.toCV reads 17 textures/,
            );
        });

        it('counts only the textures the picture reads, excluding playhead-only videos', () => {
            expect(() =>
                exec(`
                    const unused = ${images(4)};
                    const pa = $v.video('/a.mp4')._playhead.scope();
                    const pb = $v.video('/b.mp4')._playhead.scope();
                    v: $v.add($v.frameDelay($v.osc(), 7), ${images(9)});
                `),
            ).not.toThrow();
        });
    });

    describe('constants', () => {
        it('rejects a constant that is not a number a shader can hold, naming the function', () => {
            for (const bad of [
                'NaN',
                'Infinity',
                '-Infinity',
                '1e39',
                '-4e38',
            ]) {
                expect(() => exec(`v: $v.osc(${bad});`)).toThrow(
                    /\$v\.osc: freq must be a finite number within ±3\.4e38/,
                );
            }
        });

        it('accepts the largest f32', () => {
            expect(() => exec(`v: $v.osc(3.4e38);`)).not.toThrow();
        });
    });

    describe('cost', () => {
        it('counts each pass on its own, and names the one that costs too much', () => {
            expect(() =>
                exec(`
                    v: $v.edges($v.blur($v.osc()));
                    const p = $v.preview($v.edges($v.blur($v.noise())));
                `),
            ).not.toThrow();
            expect(() =>
                exec(`
                    v: $v.osc();
                    const p = $v.preview($v.blur($v.blur($v.blur($v.osc()))));
                `),
            ).toThrow(/: a preview costs \d+ evaluations per pixel/);
        });

        it('accepts two nested blurs', () => {
            expect(() => exec(`v: $v.blur($v.blur($v.osc()));`)).not.toThrow();
        });

        it('rejects three nested blurs, which re-evaluate the input thousands of times a pixel', () => {
            expect(() =>
                exec(`v: $v.blur($v.blur($v.blur($v.osc())));`),
            ).toThrow(/: track v costs \d+ evaluations per pixel/);
        });

        it('multiplies the samples of edges and blurs', () => {
            expect(() =>
                exec(`v: $v.edges($v.blur($v.blur($v.osc())));`),
            ).toThrow(/evaluations per pixel/);
        });

        it('pays a shared input once per pixel outside warps', () => {
            expect(() =>
                exec(`
                    const once = $v.blur($v.blur($v.osc()));
                    v: Array.from({ length: 8 }).reduce((x) => x.add(x), once);
                `),
            ).not.toThrow();
        });
    });
});
