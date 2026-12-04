import { describe, expect, test } from 'vitest';
import {
    addTitles,
    apply,
    fixesAt,
    ON_ONE_LINE,
    sliderBeforeCursor,
    textToCursor,
    titled,
    wrapFix,
} from './controlFixHarness';
import { startClient } from './sharedClient';

startClient();

describe('controls by signal type', () => {
    test('a note literal on a pitch param wraps in a note slider', async () => {
        const { fixes } = await fixesAt(`$saw('a|3').track();`);
        const fix = wrapFix(fixes);
        expect(fix.title).toBe(`Wrap 'freq' in a note $slider`);
        expect(fix.preferred).toBe(true);
        expect(await apply(fix)).toBe(
            `$saw($slider('freq', 'a3', 'a1', 'a5')).track();`,
        );
        expect(await sliderBeforeCursor(fix)).toBe(
            `$slider('freq', 'a3', 'a1', 'a5')`,
        );
    });

    test('an hz literal on a frequency param wraps in an hz slider', async () => {
        const { fixes } = await fixesAt(
            `$lpf($pulse('a3'), '1000|hz').track();`,
        );
        const fix = wrapFix(fixes);
        expect(fix.title).toBe(`Wrap 'cutoff' in an hz $slider`);
        expect(await apply(fix)).toBe(
            `$lpf($pulse('a3'), $slider('cutoff', '1000hz', '250hz', '4000hz')).track();`,
        );
    });

    test('a literal keeps its unit, and is printed in the configured quote', async () => {
        const { fixes } = await fixesAt(`$saw("440|hz").track();`);
        expect(await apply(wrapFix(fixes))).toBe(
            `$saw($slider('freq', '440hz', '110hz', '1760hz')).track();`,
        );
    });

    test('double-quote style applies to every generated string', async () => {
        const dq = {
            ...ON_ONE_LINE,
            quotes: 'double',
        } as const;
        const wrap = await fixesAt(`$saw('a|3').track();`, dq);
        expect(await apply(wrapFix(wrap.fixes))).toBe(
            `$saw($slider("freq", "a3", "a1", "a5")).track();`,
        );
        const add = await fixesAt(`$lpf($pulse('a3')|).track();`, dq);
        const cutoff = add.fixes.find(
            (f) => f.title === `Add hz slider for 'cutoff'`,
        )!;
        expect(await apply(cutoff)).toBe(
            `$lpf($pulse("a3"), $slider("cutoff", "261.63hz", "65.4075hz", "1046.52hz")).track();`,
        );
        const gate = await fixesAt(`$adsr(|).track();`, dq);
        const [button, toggle] = gate.fixes;
        expect(await apply(button)).toBe(`$adsr($btn("gate")).track();`);
        expect(await apply(toggle)).toBe(
            `$adsr($toggleBtn("gate", false)).track();`,
        );
    });

    test('the two-octave span is clipped to the usable range', async () => {
        // f#10 is the top of $multimode cutoff's usable range.
        const { fixes } = await fixesAt(
            `$multimode($noise('white'), 'c1|0').track();`,
        );
        expect(await apply(wrapFix(fixes))).toBe(
            `$multimode($noise('white'), $slider('cutoff', 'c10', 'c8', 'f#10')).track();`,
        );
    });

    test('a value past a usable-range limit keeps its full span', async () => {
        // 1hz is ~8 octaves below C4, under $lpf cutoff's 20hz minimum.
        const { fixes } = await fixesAt(
            `$lpf($noise('white'), '1|hz').track();`,
        );
        expect(await apply(wrapFix(fixes))).toBe(
            `$lpf($noise('white'), $slider('cutoff', '1hz', '0.25hz', '4hz')).track();`,
        );
    });

    test('a pitch param without a usable range spans two octaves', async () => {
        const { fixes } = await fixesAt(`$saw('b|8').track();`);
        expect(await apply(wrapFix(fixes))).toBe(
            `$saw($slider('freq', 'b8', 'b6', 'b10')).track();`,
        );
    });

    test('an audio input offers no control', async () => {
        const { fixes } = await fixesAt(`$lpf(0.|5, 'c4').track();`);
        expect(fixes.filter((f) => f.kind === 'wrap')).toEqual([]);
        const unset = await fixesAt(`$saw('a3'|).track();`);
        expect(addTitles(unset.fixes)).not.toContain(`Add slider for 'fm'`);
    });

    test('a string that is not a single note or hz value is not wrapped', async () => {
        const { fixes } = await fixesAt(`$saw('a3 c|4').track();`);
        expect(fixes.filter((f) => f.kind === 'wrap')).toEqual([]);
    });

    test('a number on a pitch param stays a volts slider', async () => {
        const { fixes } = await fixesAt(`$saw(0.|5).track();`);
        expect(await apply(wrapFix(fixes))).toBe(
            `$saw($slider('freq', 0.5, -1.5, 2.5)).track();`,
        );
    });

    test('a number on a gate param offers a toggle, then a button', async () => {
        const { fixes } = await fixesAt(`$adsr(|5).track();`);
        expect(
            fixes.filter((f) => f.kind === 'wrap').map((f) => f.title),
        ).toEqual([
            `Replace 'gate' with $toggleBtn`,
            `Replace 'gate' with $btn`,
        ]);
        const [toggle, button] = fixes;
        expect(toggle.preferred).toBe(true);
        expect(button.preferred).toBe(false);
        expect(await apply(toggle)).toBe(
            `$adsr($toggleBtn('gate', true)).track();`,
        );
        expect(await apply(button)).toBe(`$adsr($btn('gate')).track();`);
        const low = await fixesAt(`$adsr(|0).track();`);
        expect(await apply(low.fixes[0])).toBe(
            `$adsr($toggleBtn('gate', false)).track();`,
        );
    });

    test.each([
        ['0.5', 'false'],
        ['1', 'true'],
    ])('a gate at %s is a toggle set to %s', async (value, initial) => {
        const { fixes } = await fixesAt(`$adsr(|${value})`);
        const toggle = titled(fixes, `Replace 'gate' with $toggleBtn`);
        expect(await apply(toggle)).toBe(
            `$adsr($toggleBtn('gate', ${initial}))`,
        );
    });

    test('a number on a trig param offers a button', async () => {
        const { fixes } = await fixesAt(`$perc(|5).track();`);
        const fix = wrapFix(fixes);
        expect(fix.title).toBe(`Replace 'trigger' with $btn`);
        expect(await apply(fix)).toBe(`$perc($btn('trigger')).track();`);
    });

    test('a missing pitch param adds a note slider around the default', async () => {
        const { fixes } = await fixesAt(`$saw(|).track();`);
        const fix = fixes.find(
            (f) => f.title === `Add note slider for 'freq'`,
        )!;
        expect(await apply(fix)).toBe(
            `$saw($slider('freq', 'c4', 'c2', 'c6')).track();`,
        );
    });

    test('a missing frequency param adds an hz slider at its default', async () => {
        const { fixes } = await fixesAt(`$lpf($pulse('a3')|).track();`);
        const fix = fixes.find(
            (f) => f.title === `Add hz slider for 'cutoff'`,
        )!;
        expect(await apply(fix)).toBe(
            `$lpf($pulse('a3'), $slider('cutoff', '261.63hz', '65.4075hz', '1046.52hz')).track();`,
        );
    });

    test('a missing pitch between notes adds an hz slider at its default', async () => {
        const { fixes } = await fixesAt('cowbell: $tr808.cowbell($`c*4`|)');
        const fix = fixes.find((f) => f.title === `Add hz slider for 'freq'`)!;
        expect(await apply(fix)).toBe(
            "cowbell: $tr808.cowbell($`c*4`, { freq: $slider('freq', '540hz', '135hz', '2160hz') })",
        );
    });

    test('a missing gate param adds a button or a toggle', async () => {
        const { fixes } = await fixesAt(`$adsr(|).track();`);
        expect(addTitles(fixes).slice(0, 2)).toEqual([
            `Add button for 'gate'`,
            `Add toggle for 'gate'`,
        ]);
        expect(await apply(fixes[0])).toBe(`$adsr($btn('gate')).track();`);
        expect(await apply(fixes[1])).toBe(
            `$adsr($toggleBtn('gate', false)).track();`,
        );
        // The caret lands just past the inserted button call.
        expect(await textToCursor(fixes[0])).toBe(`$adsr($btn('gate')`);
    });
});
