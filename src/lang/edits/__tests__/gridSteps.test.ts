import { describe, expect, test } from 'vitest';

import { gridStepsAt, gridStepsEdit } from '../gridSteps';

/** `source` with `text` written as the steps of its `$grid` at `|`. */
function written(source: string, text: string): string | null {
    const at = source.indexOf('|');
    const plain = source.slice(0, at) + source.slice(at + 1);
    const edit = gridStepsEdit(plain, at, text);
    return (
        edit && plain.slice(0, edit.start) + edit.text + plain.slice(edit.end)
    );
}

describe('a $grid’s steps', () => {
    test.each([
        ["a: $sine(|$grid('c3'))", 'e3 -', "a: $sine($grid('e3 -'))"],
        ['a: $sine(|$grid(`c3`))', 'e3\n-', 'a: $sine($grid(`e3\n-`))'],
        ["a: $sine(|$grid('c3'))", "c3'2", "a: $sine($grid(`c3'2`))"],
        ["a: $sine(|$grid('c3'))", 'c3\nd3', 'a: $sine($grid(`c3\nd3`))'],
        ['a: $sine(|$grid())', 'c3 -', 'a: $sine($grid(`c3 -`))'],
        [
            "const d = |$grid('', { mode: 'kit' })",
            'bd -',
            "const d = $grid('bd -', { mode: 'kit' })",
        ],
    ])('%s takes %j', (source, text, result) => {
        expect(written(source, text)).toBe(result);
    });

    test('are written only into a $grid call with literal steps', () => {
        expect(written("a: |$sine('c3')", 'e3')).toBeNull();
        expect(written('a: |$grid(steps)', 'e3')).toBeNull();
        expect(written("a: |$sine($grid('c3'))", 'e3')).toBeNull();
    });

    test('are read as the string they spell', () => {
        expect(gridStepsAt("a: $grid('c3 - e3')", 3)).toBe('c3 - e3');
        expect(gridStepsAt('a: $grid()', 3)).toBe('');
        expect(gridStepsAt('a: $grid(s)', 3)).toBeNull();
        expect(gridStepsAt('a: $sine(1)', 3)).toBeNull();
    });
});
