import { describe, expect, test } from 'vitest';
import {
    apply,
    fixesAt,
    ON_ONE_LINE,
    titled,
    wrapFix,
    wrapped,
} from './controlFixHarness';
import { startClient } from './sharedClient';

startClient();

describe('Shoreline syntax', () => {
    test('a track label and an inline binding stay', async () => {
        expect(
            await wrapped(
                `bass$2: $saw(seq := $\`c e\`, { shape: |2 })\nlead: $sine(seq)`,
            ),
        ).toBe(
            `bass$2: $saw(seq := $\`c e\`, { shape: $slider('shape', 2, 0, 5) })\nlead: $sine(seq)`,
        );
    });

    test('a patch with a broken statement gets fixes in another', async () => {
        const { fixes } = await fixesAt(
            `const = 1\n$pulse('a3', { width: |2 })`,
        );
        expect(await apply(wrapFix(fixes))).toBe(
            `const = 1\n$pulse('a3', { width: $slider('width', 2, 0, 5) })`,
        );
    });

    test.each([
        [
            'an open call',
            `const sweep = $sine('0.2hz'|`,
            `Wrap 'freq' in an hz $slider`,
            `const sweep = $sine($slider('freq', '0.2hz', '0.05hz', '0.8hz')`,
        ],
        [
            'the last value of an open call',
            `sine: $lpfLadder(0, 'a4', 5|`,
            `Wrap 'resonance' in $slider`,
            `sine: $lpfLadder(0, 'a4', $slider('resonance', 5, 0, 5)`,
        ],
        [
            'the options of an open call',
            `kick: $mi.vcf('c3', { cutoff: 3| }`,
            `Add slider for 'resonance'`,
            `kick: $mi.vcf('c3', { cutoff: 3, resonance: $slider('resonance', 0, 0, 5) }`,
        ],
        [
            'options after a lone dot',
            `$mi.vcf('c3', |.{ cutoff: 3 })`,
            `Add slider for 'resonance'`,
            `$mi.vcf('c3', .{ cutoff: 3, resonance: $slider('resonance', 0, 0, 5) })`,
        ],
        [
            'a call after a lone dot',
            `bass: .$saw('c|2').lpf(800)`,
            `Wrap 'freq' in a note $slider`,
            `bass: .$saw($slider('freq', 'c2', 'c0', 'c4')).lpf(800)`,
        ],
        [
            'a method of a call that is cut in two',
            `chord: $saw.('c2').lpf('c3', 2|)`,
            `Wrap 'resonance' in $slider`,
            `chord: $saw.('c2').lpf('c3', $slider('resonance', 2, 0, 5))`,
        ],
        [
            'a name before =',
            `.const root = $signal('c|3')`,
            `Replace $signal('c3') with a note $slider`,
            `.const root = $slider('root', 'c3', 'c1', 'c5')`,
        ],
    ])(
        'text that does not parse gets fixes: %s',
        async (_name, marked, title, expected) => {
            const { fixes } = await fixesAt(marked);
            expect(await apply(titled(fixes, title))).toBe(expected);
        },
    );

    test('a fix that makes a statement parse formats it', async () => {
        const { fixes } = await fixesAt(`$sine( 0 ).lpf('100hz',,|)`);
        expect(await apply(titled(fixes, `Add slider for 'resonance'`))).toBe(
            `$sine(0).lpf('100hz', $slider('resonance', 0, 0, 5))`,
        );
    });

    test('a quoted pattern in the statement is left as it is', async () => {
        const { fixes } = await fixesAt(`$saw($'c e', { shape: |2 })`);
        expect(await apply(wrapFix(fixes))).toBe(
            `$saw($'c e', { shape: $slider('shape', 2, 0, 5) })`,
        );
    });

    test('a multi-line statement changes only its own lines', async () => {
        const { fixes } = await fixesAt(
            `const   a = 1\n$saw('c2')\n  .lpf('1000hz', |1) // dark\n  .out()\nconst   b = 2`,
            { ...ON_ONE_LINE, printWidth: 60 },
        );
        const fix = wrapFix(fixes);
        expect(await apply(fix)).toBe(
            `const   a = 1\n$saw('c2')\n  .lpf('1000hz', $slider('resonance', 1, 0, 5)) // dark\n  .out()\nconst   b = 2`,
        );
        const [change] = fix.action.edit!.documentChanges as {
            edits: { range: { start: { line: number } } }[];
        }[];
        const lines = change.edits.map(({ range }) => range.start.line);
        expect(new Set(lines)).toEqual(new Set([2]));
    });

    test('a comment that ends on the line of the statement is kept', async () => {
        expect(
            await wrapped(`/* a\nb */ $pulse('a3', { width: |2 }) /* c\nd */`),
        ).toBe(
            `/* a\nb */ $pulse('a3', { width: $slider('width', 2, 0, 5) }) /* c\nd */`,
        );
    });

    test('two statements on a line are both kept', async () => {
        expect(
            await wrapped(`a: $saw('c2'); b: $pulse('a3', { width: |2 });`),
        ).toBe(
            `a: $saw('c2'); b: $pulse('a3', { width: $slider('width', 2, 0, 5) });`,
        );
    });
});
