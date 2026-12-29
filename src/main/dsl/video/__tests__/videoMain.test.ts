import { validatePatchGraph } from '@modular/core';
import { describe, expect, it } from 'vitest';
import { exec } from './videoExec';

/** What the engine and the renderer are told of the finished screen. */
function mainOf(source: string) {
    const { patch, video } = exec(source);
    return {
        ...video!.main,
        opacity: patch.mixer!.video!.mainOpacity,
        patch,
        video: video!,
    };
}

const BACK = 'back: $v.osc(4)\n';

describe('$v.setMainOpacity', () => {
    it('is 1 when the patch leaves it out', () => {
        const { opacity, pass, signal } = mainOf(BACK);
        expect([opacity, pass, signal]).toEqual([1, null, undefined]);
    });

    it('gives the engine a number, and the last call wins', () => {
        const { opacity, patch, signal } = mainOf(
            `$v.setMainOpacity($sine('1hz'))\n${BACK}$v.setMainOpacity(2)\n$v.setMainOpacity(0.25)`,
        );
        expect([opacity, signal]).toEqual([0.25, undefined]);
        expect(patch.modules.map(({ moduleType }) => moduleType)).not.toContain(
            '_videoTap',
        );
    });

    it('follows a slider and a signal, which the engine is told nothing of', () => {
        const slider = mainOf(
            `${BACK}$v.setMainOpacity(0.5)\n$v.setMainOpacity($slider('Fade', 0.75, 0, 1))`,
        );
        expect(slider.patch.mixer!.video!.mainOpacity).toBeUndefined();
        expect(slider.signal).toEqual({ kind: 'uniform', slot: 0 });
        expect(slider.video.uniforms).toMatchObject([
            { kind: 'control', slot: 0, value: 0.75 },
        ]);
        const lfo = mainOf(
            `const unused = $v.osc($sine('2hz'))\n${BACK}$v.setMainOpacity($sine('1hz').range(0, 1))`,
        );
        expect(lfo.signal).toEqual({ kind: 'uniform', slot: 0 });
        expect(lfo.video.uniforms).toMatchObject([{ kind: 'tap', tap: 0 }]);
        expect(validatePatchGraph(lfo.patch)).toEqual([]);
    });

    it('leaves a patch without a video track as it is', () => {
        const { patch } = exec(
            `bass: $saw('c2')\n$v.setMainOpacity($sine('1hz'))`,
        );
        expect(patch.mixer).not.toHaveProperty('video');
        const { video } = exec(
            `const seen = $v.osc(1).preview()\n$v.setMainOpacity($sine('1hz'))`,
        );
        expect(video!.main).toEqual({ pass: null });
        expect(video!.uniforms).toEqual([]);
    });

    it.each([
        ['back', /`opacity` is one value for the whole picture/],
        ['0 / 0', /must be a finite number or an audio signal, got NaN/],
        ["'1' as any", /must be a finite number or an audio signal, got 1/],
        ['undefined as any', /or an audio signal, got undefined/],
    ])('refuses %s, and says where', (opacity, message) => {
        const run = () => exec(`${BACK}$v.setMainOpacity(${opacity})`);
        expect(run).toThrow(message);
        expect(run).toThrow(/ \(line 2\)$/);
    });
});

describe('$v.setEndOfChainCb', () => {
    it('is given the finished screen, and draws what it returns', () => {
        const { pass, video } = mainOf(
            `$v.setEndOfChainCb((mix) => mix.blur().add(back))\n${BACK}front: $v.osc(2)`,
        );
        expect(pass).toMatchObject({
            delays: [],
            label: '$v.setEndOfChainCb',
            textures: [{ kind: 'mix' }, { kind: 'track', key: 'back' }],
        });
        // The light of `back` is added to that of the screen, and the sum clipped.
        expect(pass!.wgsl).toContain('video_clip(');
        expect(video.tracks.map(({ pass: p }) => p.textures)).toEqual([[], []]);
    });

    it('is the last one given', () => {
        const { pass } = mainOf(
            `$v.setEndOfChainCb(() => $v.src(0))\n${BACK}$v.setEndOfChainCb((mix) => mix)`,
        );
        expect(pass!.textures).toEqual([{ kind: 'mix' }]);
    });

    it('adds its sliders, signals and controls to the patch', () => {
        const { patch, pianorolls, sliders, video } = exec(`
${BACK}
bass: $saw('c2')
$v.setEndOfChainCb((mix) => {
  mix.toCV().scope()
  return mix.hue($slider('Hue', 0.2, 0, 1)).add($v.osc($sine('0.5hz')))
    .scale($cycle($\`0 1\`).pianoroll())
})`);
        expect(pianorolls).toHaveLength(1);
        expect(sliders.map(({ label }) => label)).toEqual(['Hue']);
        expect(video!.uniforms).toMatchObject([
            { kind: 'control', value: 0.2 },
            { kind: 'tap', tap: 0 },
            { kind: 'tap', tap: 1 },
        ]);
        expect(video!.previews.map(({ pass }) => pass.textures)).toEqual([
            [{ kind: 'mix' }],
        ]);
        expect(patch.modules.map(({ id }) => id)).toContain(
            '__videoMain__/$sine-1',
        );
        expect(validatePatchGraph(patch)).toEqual([]);
    });

    it('stores the frame delays that no track reads, under a name of its own', () => {
        const { pass, video } = mainOf(`
const late = $v.osc(4).frameDelay()
back: late
$v.setEndOfChainCb((mix) => mix.add(mix.frameDelay(2)).add(late))`);
        expect(video.tracks[0].pass.delays).toEqual(['late/1/1']);
        expect(pass!.delays.toSorted()).toEqual([
            '__videoMain__/1/1',
            '__videoMain__/1/2',
        ]);
        expect(video.delays).toBeNull();
    });

    it('does not run without a picture on the screen', () => {
        const { video } = exec(
            `loop$1: $v.osc(1)\n$v.setEndOfChainCb(() => { throw new Error('ran') })`,
        );
        expect(video!.main).toEqual({ pass: null });
    });

    it('can set the main opacity', () => {
        expect(
            mainOf(
                `${BACK}$v.setEndOfChainCb((mix) => { $v.setMainOpacity(0.5); return mix })`,
            ).opacity,
        ).toBe(0.5);
    });

    it('keeps a scope it draws off the screen', () => {
        const { pass, video } = mainOf(
            `${BACK}$v.setEndOfChainCb((mix) => mix.add($v.scopeXY($sine('c3'))))`,
        );
        expect(video.tracks.map(({ key }) => key)).toEqual(['back']);
        expect(pass!.textures).toEqual([
            { kind: 'mix' },
            { index: 0, kind: 'scope' },
        ]);
    });

    it.each([
        [
            `$v.setEndOfChainCb((mix) => { mix.blur() })`,
            /: the callback must return a picture, got undefined \(line 2\)$/,
        ],
        [
            `$v.setEndOfChainCb(() => $saw('c2') as any)`,
            /: the callback must return a picture, got an audio signal \(line 2\)$/,
        ],
        [
            `$v.setEndOfChainCb(back as any)`,
            /: takes a function of the screen, .*, got a video signal \(line 2\)$/,
        ],
        [
            `$v.setEndOfChainCb((mix) => {\n  $v.setEndOfChainCb((m) => m)\n  return mix\n})`,
            /: `\$v\.setEndOfChainCb` is not allowed in its own callback\. \(line 3\)$/,
        ],
        [
            `$v.setEndOfChainCb((mix) =>\n  mix.out())`,
            /: A picture has no `\.out\(\)`\. .* In `\$v\.setEndOfChainCb`, return the picture\. \(line 3\)$/,
        ],
        [
            `$v.setEndOfChainCb((mix) =>\n  $v.out(mix))`,
            /: `\$v` has no `out`\. .* In `\$v\.setEndOfChainCb`, return the picture\. \(line 3\)$/,
        ],
        [
            `$v.setEndOfChainCb((mix) =>\n  mix.hue('x' as any))`,
            /got x \(line 3\)$/,
        ],
    ])('refuses %s, and says where', (line, message) => {
        expect(() => exec(BACK + line)).toThrow(message);
    });
});

describe('the `$setEndOfChainCb` callback, which runs once the pictures are built', () => {
    const SONG = `${BACK}tone: $sine('c3')\n`;

    it.each([
        ['$v.setMainOpacity', '$v.setMainOpacity(0.2)'],
        ['$v.setMainOpacity', "$v.setMainOpacity($slider('Fade', 1, 0, 1))"],
        ['$v.setEndOfChainCb', '$v.setEndOfChainCb((mix) => mix.invert())'],
        ['$v.toCV', '$v.toCV(back)'],
        ['$v.toCV', 'back.toCV()'],
        ['$v.preview', 'back.preview()'],
    ])('refuses %s: %s', (name, call) => {
        expect(() =>
            exec(
                `${SONG}$setEndOfChainCb((mix) => {\n  ${call}\n  return mix\n})`,
            ),
        ).toThrow(
            `\`${name}\` is not allowed in the \`$setEndOfChainCb\` callback. (line 4)`,
        );
    });

    it('can use a signal read from a picture before it', () => {
        const { video } = exec(
            `${SONG}const level = back.toCV()\n$setEndOfChainCb((mix) => mix.amp(level))`,
        );
        expect(video!.previews).toHaveLength(1);
    });

    it.each([
        ['of a file nothing shows', `$v.video('/b.mp4')`, ''],
        [
            'of a shown file',
            'clip',
            `const clip = $v.video('/a.mp4')\nb: clip\n`,
        ],
    ])('refuses a `_playhead` read first in it: %s', (_, file, above) => {
        expect(() =>
            exec(
                `${SONG}${above}$setEndOfChainCb((mix) => mix.amp(${file}._playhead))`,
            ),
        ).toThrow(
            '`_playhead` is not allowed in the `$setEndOfChainCb` callback. Read it into a const above the callback, and use the const there.',
        );
    });

    it('can use a `_playhead` read above it', () => {
        const { video } = exec(
            `${SONG}const at = $v.video('/a.mp4')._playhead\n$setEndOfChainCb((mix) => mix.amp(at))`,
        );
        expect(video!.playheads).toHaveLength(1);
        expect(video!.sources).toHaveLength(1);
    });
});
