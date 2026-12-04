import { describe, expect, test } from 'vitest';
import {
    addTitles,
    apply,
    fixesAt,
    sliderBeforeCursor,
    wrapFix,
} from './controlFixHarness';
import { startClient } from './sharedClient';

startClient();

describe('a param in the options', () => {
    test('wraps a numeric literal with the schema range', async () => {
        const { fixes } = await fixesAt(
            `$pulse('a3', { width: 2.|5 }).track();`,
        );
        const fix = wrapFix(fixes);
        expect(fix.title).toBe(`Wrap 'width' in $slider`);
        expect(fix.preferred).toBe(true);
        expect(await apply(fix)).toBe(
            `$pulse('a3', { width: $slider('width', 2.5, 0, 5) }).track();`,
        );
    });

    test('the caret lands just past the inserted call', async () => {
        const { fixes } = await fixesAt(
            `$pulse('a3', { width: 2.|5 }).track();`,
        );
        expect(await sliderBeforeCursor(wrapFix(fixes))).toBe(
            `$slider('width', 2.5, 0, 5)`,
        );
    });

    test('cursor on the property name still offers the wrap', async () => {
        const { fixes } = await fixesAt(
            `$pulse('a3', { wid|th: 2.5 }).track();`,
        );
        const fix = wrapFix(fixes);
        expect(await apply(fix)).toBe(
            `$pulse('a3', { width: $slider('width', 2.5, 0, 5) }).track();`,
        );
    });

    test('quoted keys resolve like identifier keys', async () => {
        const { fixes } = await fixesAt(
            `$pulse('a3', { 'width': 2.|5 }).track();`,
        );
        const fix = wrapFix(fixes);
        expect(await apply(fix)).toBe(
            `$pulse('a3', { width: $slider('width', 2.5, 0, 5) }).track();`,
        );
    });
});

describe('an argument of a method', () => {
    test('.amp uses the $amp factor range', async () => {
        const { fixes } = await fixesAt(`$sine('c4').amp(0.|3).track();`);
        const fix = wrapFix(fixes);
        expect(await apply(fix)).toBe(
            `$sine('c4')\n  .amp($slider('factor', 0.3, 0, 10))\n  .track();`,
        );
    });

    test('sugar on a $ pattern template resolves', async () => {
        const { fixes } = await fixesAt('$`c3 e3`.amp(0.|3).track();');
        expect(await apply(wrapFix(fixes))).toBe(
            "$`c3 e3`.amp($slider('factor', 0.3, 0, 10)).track();",
        );
    });

    test('a $ pattern template takes no video methods', async () => {
        expect((await fixesAt('$`c3 e3`.kaleid(|4);')).fixes).toEqual([]);
    });
});

describe('an argument of a chain module', () => {
    test('a chain module maps arguments past the receiver', async () => {
        const { fixes } = await fixesAt(`$sine(0).lpf('100hz', 2.|5).track();`);
        const fix = wrapFix(fixes);
        expect(fix.title).toBe(`Wrap 'resonance' in $slider`);
        expect(await apply(fix)).toBe(
            `$sine(0)\n  .lpf('100hz', $slider('resonance', 2.5, 0, 5))\n  .track();`,
        );
    });

    test('a chain off a $ pattern template resolves', async () => {
        const { fixes } = await fixesAt("$`c3 e3`.lpf('800hz', 2.|5).track();");
        expect(await apply(wrapFix(fixes))).toBe(
            "$`c3 e3`.lpf('800hz', $slider('resonance', 2.5, 0, 5)).track();",
        );
    });

    test('.wet mix wraps with the crossfade range', async () => {
        const { fixes } = await fixesAt(
            `$sine(0).lpf('100hz').wet(2.|5).track();`,
        );
        const fix = wrapFix(fixes);
        expect(fix.title).toBe(`Wrap 'mix' in $slider`);
        expect(await apply(fix)).toBe(
            `$sine(0)\n  .lpf('100hz')\n  .wet($slider('mix', 2.5, 0, 5))\n  .track();`,
        );
    });
});

describe('namespaced modules', () => {
    test('direct dotted factory call resolves', async () => {
        const { fixes } = await fixesAt(
            `$mi.chorus($sine(0), { amount: 2.|5 }).track();`,
        );
        const fix = wrapFix(fixes);
        expect(fix.title).toBe(`Wrap 'amount' in $slider`);
        expect(await apply(fix)).toBe(
            `$mi.chorus($sine(0), { amount: $slider('amount', 2.5, 0, 5) }).track();`,
        );
    });

    test('dotted chain path resolves', async () => {
        const { fixes } = await fixesAt(
            `$sine(0).mi.chorus({ amount: 2.|5 }).track();`,
        );
        const fix = wrapFix(fixes);
        expect(fix.title).toBe(`Wrap 'amount' in $slider`);
        expect(await apply(fix)).toBe(
            `$sine(0)\n  .mi.chorus({ amount: $slider('amount', 2.5, 0, 5) })\n  .track();`,
        );
    });

    test('a dotted factory split across lines resolves', async () => {
        const { fixes } = await fixesAt(
            `$mi\n  // comment\n  .chorus($sine(0), { amount: 2.|5 }).track();`,
        );
        const fix = wrapFix(fixes);
        expect(fix.title).toBe(`Wrap 'amount' in $slider`);
        expect(await apply(fix)).toBe(
            `$mi\n  // comment\n  .chorus($sine(0), { amount: $slider('amount', 2.5, 0, 5) })\n  .track();`,
        );
    });

    test('a namespaced drum call broken across lines resolves', async () => {
        const { fixes } = await fixesAt(
            `$tr808\n  .lowConga($pulse('2hz'), {\n    |\n    restart: false,\n  })\n  .track();`,
        );
        expect(addTitles(fixes)).toContain(`Add slider for 'decay'`);
    });
});

describe('positional arguments', () => {
    test('wraps a positional literal by its param name', async () => {
        const { fixes } = await fixesAt(
            `$lpf($sine(0), '100hz', 2.|5).track();`,
        );
        const fix = wrapFix(fixes);
        expect(fix.title).toBe(`Wrap 'resonance' in $slider`);
        expect(await apply(fix)).toBe(
            `$lpf($sine(0), '100hz', $slider('resonance', 2.5, 0, 5)).track();`,
        );
    });
});

describe('values out of range', () => {
    test('widens the max to include the value', async () => {
        const { fixes } = await fixesAt(`$pulse('a3', { width: |7 }).track();`);
        expect(await apply(wrapFix(fixes))).toBe(
            `$pulse('a3', { width: $slider('width', 7, 0, 7) }).track();`,
        );
    });

    test('widens the min and preserves the sign', async () => {
        const { fixes } = await fixesAt(`$pulse('a3', { pwm: -|6 }).track();`);
        expect(await apply(wrapFix(fixes))).toBe(
            `$pulse('a3', { pwm: $slider('pwm', -6, -6, 5) }).track();`,
        );
    });
});

describe('caret at a literal edge', () => {
    test('a caret just past a literal still wraps it', async () => {
        for (const [text, expected] of [
            [
                `$pulse('a3', { width: 2.5| }).track();`,
                `$slider('width', 2.5, 0, 5)`,
            ],
            [
                `$pulse('a3', { pwm: -6| }).track();`,
                `$slider('pwm', -6, -6, 5)`,
            ],
            [
                `$lpf($pulse('a3'), '100hz', 2.5|).track();`,
                `$slider('resonance', 2.5, 0, 5)`,
            ],
            [`$pulse('a3'|).track();`, `$slider('freq', 'a3', 'a1', 'a5')`],
            [`$sine('c4').amp(0.3|).track();`, `$slider('factor', 0.3, 0, 10)`],
        ]) {
            const { fixes } = await fixesAt(text);
            const fix = wrapFix(fixes);
            expect(fix.preferred).toBe(true);
            expect(await apply(fix)).toContain(expected);
        }
    });

    test('a caret just before a literal still wraps it', async () => {
        const { fixes } = await fixesAt(
            `$pulse('a3', { width: |2.5 }).track();`,
        );
        expect(await apply(wrapFix(fixes))).toBe(
            `$pulse('a3', { width: $slider('width', 2.5, 0, 5) }).track();`,
        );
    });

    test('a caret past an inner call adds to the call being edited', async () => {
        const { fixes } = await fixesAt(`$lpf($sine(0)|).track();`);
        expect(addTitles(fixes)).toContain(`Add hz slider for 'cutoff'`);
        expect(addTitles(fixes)).not.toContain(`Add slider for 'pwm'`);
    });
});

describe('how a literal is written', () => {
    test('a negated literal keeps its text and reads its value', async () => {
        const { fixes } = await fixesAt(
            `$pulse('a3', { pwm: -1_0|00 }).track();`,
        );
        expect(await apply(wrapFix(fixes))).toBe(
            `$pulse('a3', { pwm: $slider('pwm', -1_000, -1000, 5) }).track();`,
        );
        const hex = await fixesAt(`$pulse('a3', { pwm: -0x|2 }).track();`);
        expect(await apply(wrapFix(hex.fixes))).toBe(
            `$pulse('a3', { pwm: $slider('pwm', -0x2, -5, 5) }).track();`,
        );
    });
});

describe('a const the patch declares', () => {
    test('sugar on a const the patch declares still resolves', async () => {
        const { fixes } = await fixesAt(
            `const osc = $pulse('a3');\nosc.amp(0.|3).track();`,
        );
        expect(await apply(wrapFix(fixes))).toBe(
            `const osc = $pulse('a3');\nosc.amp($slider('factor', 0.3, 0, 10)).track();`,
        );
    });
});
