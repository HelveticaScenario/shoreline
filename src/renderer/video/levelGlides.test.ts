import { describe, expect, it } from 'vitest';
import { stripState } from '../../shared/video/__tests__/stripState';
import { VIDEO_MAIN_KEY } from '../../shared/video/videoMix';
import { LevelGlides } from './levelGlides';

/** Plays frames `step` seconds apart, giving each value `level` of one track is set to. */
function plays(step: number, level: 'hue' | 'opacity', targets: number[]) {
    const glides = new LevelGlides();
    return targets.map((target, k) => {
        glides.begin(1000 + k * step);
        return glides.glide('a', level, target);
    });
}

/** Expects each of `seen` to be as `want`. */
const expectValues = (seen: number[], want: number[]) => {
    expect(seen).toHaveLength(want.length);
    seen.forEach((v, k) => expect(v, `frame ${k}`).toBeCloseTo(want[k]));
};

describe('a level that glides', () => {
    it('starts at its value, then moves in a straight line for 0.03 seconds', () => {
        const seen = plays(0.01, 'opacity', [0, 0.9, 0.9, 0.9, 0.9]);
        expectValues(seen, [0, 0.3, 0.6, 0.9, 0.9]);
        expect(seen.at(-1)).toBe(0.9);
    });

    it('sets off again from where it is when its value changes on the way', () => {
        expectValues(
            plays(0.01, 'opacity', [0, 0.9, 0, 0, 0]),
            [0, 0.3, 0.2, 0.1, 0],
        );
    });

    it('keeps up with a fader that moves on every frame', () => {
        const targets = Array.from({ length: 30 }, (_, k) => k / 30);
        const seen = plays(1 / 60, 'opacity', targets);
        seen.forEach((v, k) => expect(targets[k] - v).toBeLessThan(0.04));
    });

    it('sets off from the picture that stayed up when a frame comes late', () => {
        const [first, second, third] = plays(0.5, 'opacity', [0, 0.9, 0.9]);
        expect([first, third]).toEqual([0, 0.9]);
        expect(second).toBeCloseTo(0.6);
    });

    it('goes the shorter way round to a hue', () => {
        expectValues(
            plays(0.01, 'hue', [0.4, -0.45, -0.45, -0.45, -0.45]),
            [0.4, 0.45, 0.5, 0.55, -0.45],
        );
    });
});

it('keeps the tracks apart, and forgets those that are gone', () => {
    const glides = new LevelGlides();
    glides.begin(1);
    glides.glide('a', 'x', 0);
    glides.glide('b', 'x', 1);
    glides.keep(['b']);
    glides.begin(1.01);
    expect(glides.glide('a', 'x', 0.6)).toBe(0.6);
    expect(glides.glide('b', 'x', 0.4)).toBeCloseTo(0.8);
});

describe('the ramp of a move', () => {
    const mix = (opacity: number, zoom = 1, mainOpacity = 1) => ({
        mainOpacity,
        strips: [stripState('a', { levels: { opacity, zoom } })],
        updateId: 1,
    });
    /** Glides at rest at `mix(0)`, and a frame `step` seconds after the last. */
    const resting = () => {
        const glides = new LevelGlides();
        let time = 1;
        const frame = (
            step: number,
            { mainOpacity, strips: [{ levels }] }: ReturnType<typeof mix>,
        ) => {
            time += step;
            glides.begin(time);
            return [
                glides.glide('a', 'opacity', levels.opacity!),
                glides.glide('a', 'zoom', levels.zoom!),
                glides.glide(VIDEO_MAIN_KEY, 'opacity', mainOpacity),
            ];
        };
        frame(0, mix(0));
        return { frame, glides };
    };

    it('is that of the levels it changes alone, and of that move alone', () => {
        const { frame, glides } = resting();
        glides.ramp(mix(0), mix(0.8), 0.08);
        expectValues(frame(0.01, mix(0.8, 1, 0)), [0.1, 1, 2 / 3]);
        for (let k = 0; k < 7; k++) frame(0.01, mix(0.8, 1, 0));
        expectValues(frame(0.01, mix(0.5, 1, 0)), [0.7, 1, 0]);
    });

    it('reaches the main opacity too', () => {
        const { frame, glides } = resting();
        glides.ramp(mix(0), mix(0, 1, 0), 0.08);
        expectValues(frame(0.02, mix(0, 1, 0)), [0, 1, 0.75]);
    });

    it('is the last one asked for before the level moves', () => {
        const { frame, glides } = resting();
        glides.ramp(mix(0), mix(0.4), 0.08);
        glides.ramp(mix(0.4), mix(0.9), undefined);
        expect(frame(0.01, mix(0.9))[0]).toBeCloseTo(0.3);
    });
});
