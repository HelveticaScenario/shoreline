import { describe, expect, test } from 'vitest';
import { addFix, apply, fixesAt, wrapFix, wrapped } from './controlFixHarness';
import { startClient } from './sharedClient';

startClient();

async function wrapsAt(marked: string): Promise<number> {
    const { fixes } = await fixesAt(marked);
    return fixes.filter(({ kind }) => kind === 'wrap').length;
}

describe('literals inside arguments', () => {
    test('a poly array element takes its param control', async () => {
        expect(await wrapped(`out: $saw(['a3', 'c|4'])`)).toBe(
            `out: $saw(['a3', $slider('freq', 'c4', 'c2', 'c6')])`,
        );
        expect(await wrapped(`$saw('a3').lpf(['200hz', '4|00hz'])`)).toBe(
            `$saw('a3').lpf(['200hz', $slider('cutoff', '400hz', '100hz', '1600hz')])`,
        );
        expect(await wrapped(`out: $saw('a3', { shape: [1, 2.|5] })`)).toBe(
            `out: $saw('a3', { shape: [1, $slider('shape', 2.5, 0, 5)] })`,
        );
    });

    test('a poly array element of an API param takes its control', async () => {
        expect(await wrapped(`$phase.bend([1.|5, 2])`)).toBe(
            `$phase.bend([$slider('amount', 1.5, -5, 5), 2])`,
        );
        expect(
            await wrapped(`out: $saw('a3').track({ gain: [1.|5, 2] })`),
        ).toBe(
            `out: $saw('a3').track({ gain: [$slider('gain', 1.5, 0, 5), 2] })`,
        );
    });

    test('an element of a list of signals wraps', async () => {
        expect(await wrapped(`$mix([$saw('a3'), 1.|5])`)).toBe(
            `$mix([$saw('a3'), $slider('inputs', 1.5, 0, 5)])`,
        );
        expect(await wrapped(`$step([1.|5, 2], $btn('next'))`)).toBe(
            `$step([$slider('steps', 1.5, 0, 5), 2], $btn('next'))`,
        );
    });

    test('only the signal positions of a tuple wrap', async () => {
        expect(await wrapped(`$keyframes([[1.|5, 0]])`)).toBe(
            `$keyframes([[$slider('keyframes', 1.5, 0, 5), 0]])`,
        );
        expect(await wrapsAt(`$keyframes([[1.5, |0]])`)).toBe(0);
        const slice = `$sampler('x.wav', $btn('g'), { slice: [[0, 0.5], 1.|5] })`;
        expect(await wrapped(slice)).toBe(
            `$sampler('x.wav', $btn('g'), { slice: [[0, 0.5], $slider('slice', 1.5, 0, 5)] })`,
        );
        expect(
            await wrapsAt(
                `$sampler('x.wav', $btn('g'), { slice: [[0, 0.|5], 1.5] })`,
            ),
        ).toBe(0);
    });

    test('a member of a nested object takes its declared control', async () => {
        const eq = (member: string) =>
            `$eq($saw('a3'), { sections: [{ freq: '1000hz', ${member} }] })`;
        expect(await wrapped(eq('gain: |3'))).toBe(
            `$eq($saw('a3'), { sections: [{ freq: '1000hz', gain: $slider('gain', 3, -24, 24) }] })`,
        );
        expect(await wrapped(eq('q: |4'))).toBe(
            `$eq($saw('a3'), { sections: [{ freq: '1000hz', q: $slider('q', 4, 0.1, 20) }] })`,
        );
        expect(
            await wrapped(
                `$eq($saw('a3'), { sections: [{ freq: '10|00hz' }] })`,
            ),
        ).toBe(
            `$eq($saw('a3'), { sections: [{ freq: $slider('freq', '1000hz', '250hz', '4000hz') }] })`,
        );
    });

    test('a signal param with a non-signal alternative wraps', async () => {
        expect(await wrapped(`$quantizer($saw('a3'), 'c|4')`)).toBe(
            `$quantizer($saw('a3'), $slider('scale', 'c4', 'c2', 'c6'))`,
        );
        expect(
            await wrapped(`$sampler('x.wav', $btn('g'), { slice: 1.|5 })`),
        ).toBe(
            `$sampler('x.wav', $btn('g'), { slice: $slider('slice', 1.5, 0, 5) })`,
        );
    });

    test('a $c holding an element literal is replaced', async () => {
        const { fixes } = await fixesAt(`$mix([$saw('a3'), $c(1.|5)])`);
        const fix = wrapFix(fixes);
        expect(fix.title).toBe(`Replace $c(1.5) with $slider`);
        expect(await apply(fix)).toBe(
            `$mix([$saw('a3'), $slider('inputs', 1.5, 0, 5)])`,
        );
    });

    test('an element after a spread has no known slot', async () => {
        expect(await wrapsAt(`out: $saw([...['a3'], 'c|4'])`)).toBe(0);
    });
});

describe('required API params', () => {
    test('a missing required knob is added at 0 within its range', async () => {
        const { fixes } = await fixesAt(`$phase.bend(|)`);
        expect(await apply(addFix(fixes, 'amount'))).toBe(
            `$phase.bend($slider('amount', 0, -5, 5))`,
        );
        const nested = await fixesAt(
            `$wavetable('a3', 'x.wav', { phase: $phase.sync(|) })`,
        );
        expect(await apply(addFix(nested.fixes, 'ratio'))).toBe(
            `$wavetable('a3', 'x.wav', { phase: $phase.sync($slider('ratio', 0, 0, 5)) })`,
        );
    });

    test('a missing required knob starts at its stated default', async () => {
        const { fixes } = await fixesAt(`$phase.pwm(|)`);
        expect(await apply(addFix(fixes, 'width'))).toBe(
            `$phase.pwm($slider('width', 2.5, 0, 5))`,
        );
    });

    test('a missing required signal with no stated range is never added', async () => {
        for (const call of [
            `$v.layer(|)`,
            `$v.invert(|)`,
            `$v.scopeXY(|)`,
            `$sine('c4').range(|)`,
            `$v.osc(1).scale(|)`,
        ]) {
            const { fixes } = await fixesAt(call);
            expect(
                fixes.filter((f) => f.kind !== 'wrap'),
                call,
            ).toEqual([]);
        }
    });
});
