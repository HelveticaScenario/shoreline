import { describe, expect, test } from 'vitest';
import {
    addFix,
    addTitles,
    apply,
    fixesAt,
    sliderBeforeCursor,
    wrapFix,
} from './controlFixHarness';
import { startClient } from './sharedClient';

startClient();

describe('sliders for missing params', () => {
    test('offers unset signal params, not supplied ones', async () => {
        const { fixes } = await fixesAt(`out: $pulse('a3'|).track();`);
        const titles = addTitles(fixes);
        expect(titles).toContain(`Add slider for 'width'`);
        expect(titles).toContain(`Add slider for 'pwm'`);
        expect(titles).toContain(`Add slider for 'sync'`);
        expect(titles).toContain(`Add button for 'restart'`);
        expect(titles).toContain(`Add slider for 'phaseOffset'`);
        expect(titles).not.toContain(`Add note slider for 'freq'`);
    });

    test('a param with no declared default is not added at a guessed value', async () => {
        // `freq` turns anti-aliasing on, so a control at any pitch changes it.
        const { fixes } = await fixesAt(`out: $fold($sine('c3'), 2|).track();`);
        expect(addTitles(fixes)).not.toContain(`Add note slider for 'freq'`);
    });

    test('a param whose unset behaviour is described starts at its declared default', async () => {
        const { fixes } = await fixesAt(
            `out: $slew($sine('1hz'), { fall: 0.5| }).track();`,
        );
        const rise = addFix(fixes, 'rise');
        expect(await sliderBeforeCursor(rise)).toBe(
            `$slider('rise', 0.01, 0.001, 10)`,
        );
    });

    test("$arp's octaves is added at its default", async () => {
        const { fixes } = await fixesAt(
            `out: $saw($arp('c3:M7', 0|)).track();`,
        );
        expect(await sliderBeforeCursor(addFix(fixes, 'octaves'))).toBe(
            `$slider('octaves', 10, 1, 10)`,
        );
    });

    test('creates the config object when absent', async () => {
        const { fixes } = await fixesAt(`out: $pulse('a3'|).track();`);
        const width = fixes.find((f) => f.title === `Add slider for 'width'`)!;
        expect(await apply(width)).toBe(
            `out: $pulse('a3', { width: $slider('width', 2.5, 0, 5) }).track();`,
        );
        expect(await sliderBeforeCursor(width)).toBe(
            `$slider('width', 2.5, 0, 5)`,
        );
    });

    test('appends to an existing config object and omits set keys', async () => {
        const { fixes } = await fixesAt(
            `out: $pulse('a3', { width: 2.5| }).track();`,
        );
        const titles = addTitles(fixes);
        expect(titles).not.toContain(`Add slider for 'width'`);
        const pwm = fixes.find((f) => f.title === `Add slider for 'pwm'`)!;
        expect(await apply(pwm)).toBe(
            `out: $pulse('a3', { width: 2.5, pwm: $slider('pwm', 0, -5, 5) }).track();`,
        );
    });

    test('inserts into an empty config object', async () => {
        const { fixes } = await fixesAt(`out: $pulse('a3', {|}).track();`);
        const pwm = fixes.find((f) => f.title === `Add slider for 'pwm'`)!;
        expect(await apply(pwm)).toBe(
            `out: $pulse('a3', { pwm: $slider('pwm', 0, -5, 5) }).track();`,
        );
    });

    test('fills the next open positional slot positionally', async () => {
        const { fixes } = await fixesAt(
            `out: $lpf($sine(0), '100hz'|).track();`,
        );
        const res = fixes.find(
            (f) => f.title === `Add slider for 'resonance'`,
        )!;
        expect(await apply(res)).toBe(
            `out: $lpf($sine(0), '100hz', $slider('resonance', 0, 0, 5)).track();`,
        );
    });

    test('omits params behind an unfilled positional slot', async () => {
        const { fixes } = await fixesAt(`out: $lpf($sine(0)|).track();`);
        const titles = addTitles(fixes);
        expect(titles).toContain(`Add hz slider for 'cutoff'`);
        expect(titles).not.toContain(`Add slider for 'resonance'`);
    });

    test('chains treat the injected signal as supplied', async () => {
        const { fixes } = await fixesAt(`out: $sine(0).lpf('100hz'|).track();`);
        const titles = addTitles(fixes);
        expect(titles).toContain(`Add slider for 'resonance'`);
        expect(titles).not.toContain(`Add slider for 'input'`);
        expect(titles).not.toContain(`Add hz slider for 'cutoff'`);
    });

    test('a chain of two names takes its options', async () => {
        const { fixes } = await fixesAt(`$sine(0).mi.chorus(|)`);
        expect(await apply(addFix(fixes, 'amount'))).toBe(
            `$sine(0).mi.chorus({ amount: $slider('amount', 2.5, 0, 5) })`,
        );
    });

    test('shorthand config properties count as supplied', async () => {
        const { fixes } = await fixesAt(
            `const width = 1;\n$pulse('a3', { width| }).track();`,
        );
        expect(addTitles(fixes)).not.toContain(`Add slider for 'width'`);
    });

    test('inner call wins over the outer one', async () => {
        const { fixes } = await fixesAt(
            `out: $lpf($sine(|0), '100hz').track();`,
        );
        const titles = addTitles(fixes);
        expect(titles).toContain(`Add slider for 'phaseOffset'`);
        expect(titles).not.toContain(`Add hz slider for 'cutoff'`);
    });
});

describe('stray and trailing commas', () => {
    test('a positional add after a trailing comma takes it as its separator', async () => {
        const { fixes } = await fixesAt(`out: $sine(0).lpf('100hz',|).track()`);
        expect(await apply(addFix(fixes, 'resonance'))).toBe(
            `out: $sine(0)\n  .lpf('100hz', $slider('resonance', 0, 0, 5))\n  .track()`,
        );
    });

    test('stray commas in the edited argument list are dropped', async () => {
        const { fixes } = await fixesAt(
            `out: $sine(0).lpf('100hz',,|).track()`,
        );
        expect(await apply(addFix(fixes, 'resonance'))).toBe(
            `out: $sine(0)\n  .lpf('100hz', $slider('resonance', 0, 0, 5))\n  .track()`,
        );
        const empty = await fixesAt(`out: $saw(,|).track()`);
        expect(await apply(empty.fixes[0])).toBe(
            `out: $saw($slider('freq', 'c4', 'c2', 'c6')).track()`,
        );
    });

    test('stray commas in the edited object are dropped', async () => {
        const { fixes } = await fixesAt(
            `out: $pulse('a3', { width: 1,, |}).track()`,
        );
        expect(await apply(addFix(fixes, 'pwm'))).toBe(
            `out: $pulse('a3', { width: 1, pwm: $slider('pwm', 0, -5, 5) }).track()`,
        );
        const empty = await fixesAt(`out: $pulse('a3', {|,}).track()`);
        expect(await apply(addFix(empty.fixes, 'pwm'))).toBe(
            `out: $pulse('a3', { pwm: $slider('pwm', 0, -5, 5) }).track()`,
        );
    });

    test('a multi-line argument list gets the new argument on its own line', async () => {
        const { fixes } = await fixesAt(
            `out: $sine(0).lpf(\n  '100hz',|\n).track()`,
            { printWidth: 40 },
        );
        expect(await apply(addFix(fixes, 'resonance'))).toBe(
            `out: $sine(0)\n  .lpf(\n    '100hz',\n    $slider('resonance', 0, 0, 5),\n  )\n  .track()`,
        );
    });

    test('a stray comma elsewhere in the call does not block the fix', async () => {
        const { fixes } = await fixesAt(
            `out: $pulse('a3',, { width: 2.|5 }).track()`,
        );
        expect(await apply(wrapFix(fixes))).toBe(
            `out: $pulse('a3',, { width: $slider('width', 2.5, 0, 5) }).track()`,
        );
    });

    test('stray commas around a comment are dropped, the comment kept', async () => {
        const { fixes } = await fixesAt(
            `out: $sine(0).lpf('100hz', /* c */ ,,|).track()`,
        );
        expect(await apply(addFix(fixes, 'resonance'))).toBe(
            `out: $sine(0)\n  .lpf('100hz', $slider('resonance', 0, 0, 5) /* c */)\n  .track()`,
        );
    });

    test('a comma inside a comment is never taken for a separator', async () => {
        const { fixes } = await fixesAt(
            `out: $sine(0).lpf('100hz' /* a, b */,|).track()`,
        );
        expect(await apply(addFix(fixes, 'resonance'))).toBe(
            `out: $sine(0)\n  .lpf('100hz' /* a, b */, $slider('resonance', 0, 0, 5))\n  .track()`,
        );
    });
});
