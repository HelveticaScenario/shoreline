import { describe, expect, test } from 'vitest';
import { formatDsl } from '../../../../lsp/lspHelpers';

describe('formatting inline bindings', () => {
    test('a binding prints as `:=`, unbracketed as an argument', async () => {
        expect(
            await formatDsl('lead:   $sine(seq:=$`c e g`).amp($perc( seq ))'),
        ).toBe('lead: $sine(seq := $`c e g`).amp($perc(seq))');
    });

    test('a typed binding keeps its type', async () => {
        expect(await formatDsl("$sine(seq:Pattern:=$('c e'))")).toBe(
            "$sine(seq: Pattern := $('c e'))",
        );
    });

    test('a binding keeps the brackets its operands need', async () => {
        expect(await formatDsl('$sine(1 + (a := 2))')).toBe(
            '$sine(1 + (a := 2))',
        );
    });

    test('a binding in an array or object reads unbracketed', async () => {
        expect(await formatDsl('$mix([a := $saw(1), $sine(a)])')).toBe(
            '$mix([a := $saw(1), $sine(a)])',
        );
        expect(await formatDsl('$sine(1).track({ gain: g := 2 })')).toBe(
            '$sine(1).track({ gain: g := 2 })',
        );
    });

    test('a long binding breaks like an assignment', async () => {
        expect(
            await formatDsl(
                "out: $sine(seq := $('c e g b d f a c e g b d f a c e g')).amp(1)",
            ),
        ).toMatchInlineSnapshot(`
          "out: $sine(
            seq := $('c e g b d f a c e g b d f a c e g'),
          ).amp(1)"
        `);
    });

    test('formatting is stable', async () => {
        const once = await formatDsl(
            "a := $saw('c2')\nx ? $sine(b := 1).amp(b) : 0",
        );
        expect(await formatDsl(once)).toBe(once);
    });

    test('a `:=` in a string or comment is text', async () => {
        expect(await formatDsl("const s = 'a := b' // c := d")).toBe(
            "const s = 'a := b' // c := d",
        );
    });
});
