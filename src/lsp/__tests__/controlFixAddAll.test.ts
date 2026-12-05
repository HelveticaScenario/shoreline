import { describe, expect, test } from 'vitest';
import {
    apply,
    fixesAt,
    sliderBeforeCursor,
    type OfferedFix,
} from './controlFixHarness';
import { startClient } from './sharedClient';

startClient();

async function addAll(marked: string): Promise<OfferedFix | undefined> {
    const { fixes } = await fixesAt(marked);
    return fixes.find(({ kind }) => kind === 'addAll');
}

describe('add controls for all unset params', () => {
    test('creates the config object with a control for each unset param', async () => {
        const fix = await addAll(`$pulse('a3'|).track();`);
        expect(await apply(fix!)).toBe(
            `$pulse('a3', { width: $slider('width', 2.5, 0, 5), pwm: $slider('pwm', 0, -5, 5), sync: $slider('sync', 0, 0, 3), restart: $btn('restart'), phaseOffset: $slider('phaseOffset', 0, 0, 1) }).track();`,
        );
        expect(await sliderBeforeCursor(fix!)).toBe(
            `$slider('phaseOffset', 0, 0, 1)`,
        );
    });

    test('a gate gets a toggle and a trigger a button', async () => {
        const fix = await addAll(`$adsr(|).track();`);
        const out = await apply(fix!);
        expect(out).toContain(`$adsr($toggleBtn('gate', false), {`);
        expect(out).toContain(`retrigger: $btn('retrigger')`);
    });

    test('fills the open positional slots, then the config object', async () => {
        const fix = await addAll(`$lpf($sine(0)|).track();`);
        expect(await apply(fix!)).toBe(
            `$lpf($sine(0), $slider('cutoff', '261.63hz', '65.4075hz', '1046.52hz'), $slider('resonance', 0, 0, 5)).track();`,
        );
    });

    test('appends to an existing config object, skipping set keys', async () => {
        const fix = await addAll(`$pulse('a3', { width: 2.5| }).track();`);
        const out = await apply(fix!);
        expect(out).toContain(
            `pwm: $slider('pwm', 0, -5, 5), sync: $slider('sync', 0, 0, 3), restart: $btn('restart'), phaseOffset: $slider('phaseOffset', 0, 0, 1)`,
        );
        expect(out.match(/width/g)).toHaveLength(1);
    });

    test('labels stay unique against existing controls', async () => {
        const fix = await addAll(
            `$slider('width', 1, 0, 5);\n$pulse('a3'|).track();`,
        );
        expect(await apply(fix!)).toBe(
            `$slider('width', 1, 0, 5);\n$pulse('a3', { width: $slider('width 2', 2.5, 0, 5), pwm: $slider('pwm', 0, -5, 5), sync: $slider('sync', 0, 0, 3), restart: $btn('restart'), phaseOffset: $slider('phaseOffset', 0, 0, 1) }).track();`,
        );
    });

    test('nothing is added where a spread or computed key may set it', async () => {
        for (const text of [
            `$pulse('a3', { ...cfg| }).track();`,
            `$pulse('a3', { [k]: 1| }).track();`,
            `$pulse('a3', { width: 1, get pwm() { return 0; }| }).track();`,
            `$pulse(...args|).track();`,
        ]) {
            const { fixes } = await fixesAt(text);
            expect(fixes.filter((f) => f.kind !== 'wrap')).toEqual([]);
        }
    });

    test('is not offered when only one param is unset', async () => {
        expect(await addAll(`$sine(0).lpf('100hz'|).track();`)).toBeUndefined();
    });
});
