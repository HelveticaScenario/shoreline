import { describe, expect, test } from 'vitest';

import {
    gridOptionAt,
    gridOptionEdit,
    gridStepsAt,
    gridStepsEdit,
} from '../gridSteps';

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
        [
            "a: $sine(|$grid('<c3>*16'))",
            '<e3 ->*16',
            "a: $sine($grid('<e3 ->*16'))",
        ],
        [
            'a: $sine(|$grid(`<c3>*16`))',
            '\n  <\n    e3,\n    g3\n  >*16\n',
            'a: $sine($grid(`\n  <\n    e3,\n    g3\n  >*16\n`))',
        ],
        [
            'a: $sine(|$grid(`\n  <\n    c3\n  >*16\n`))',
            '\n  <\n    e3,\n    g3\n  >*16\n',
            'a: $sine($grid(`\n  <\n    e3,\n    g3\n  >*16\n`))',
        ],
        [
            "a: $sine(|$grid('<c3>*16'))",
            "<c3'2>*16",
            "a: $sine($grid(`<c3'2>*16`))",
        ],
        [
            "  a: $sine(|$grid('<c3>*16'))",
            '\n  <\n    bd -,\n    sd -\n  >*16\n',
            '  a: $sine($grid(`\n    <\n      bd -,\n      sd -\n    >*16\n  `))',
        ],
        [
            "  a: $sine(|$grid('<c3>*16'))",
            '\n  <\n    bd -,\n\n    sd -\n  >*16\n',
            '  a: $sine($grid(`\n    <\n      bd -,\n\n      sd -\n    >*16\n  `))',
        ],
        [
            "  const d = |$grid('', { mode: 'kit' })",
            '\n  <\n    bd -,\n    sd -\n  >*16\n',
            "  const d = $grid(`\n    <\n      bd -,\n      sd -\n    >*16\n  `, { mode: 'kit' })",
        ],
        [
            '  a: $sine(|$grid(`\n    <\n      bd -,\n      sd -\n    >*16\n  `))',
            '\n  <\n    bd sd,\n    sd -\n  >*16\n',
            '  a: $sine($grid(`\n    <\n      bd sd,\n      sd -\n    >*16\n  `))',
        ],
        ['a: $sine(|$grid())', '<c3 ->*16', 'a: $sine($grid(`<c3 ->*16`))'],
        [
            "const d = |$grid('', { mode: 'kit' })",
            '<bd ->*16',
            "const d = $grid('<bd ->*16', { mode: 'kit' })",
        ],
    ])('%s takes %j', (source, text, result) => {
        expect(written(source, text)).toBe(result);
    });

    test('are written only into a $grid call with literal steps', () => {
        expect(written("a: |$sine('c3')", '<e3>*16')).toBeNull();
        expect(written('a: |$grid(steps)', '<e3>*16')).toBeNull();
        expect(written("a: |$sine($grid('<c3>*16'))", '<e3>*16')).toBeNull();
    });

    test('are read as the string they spell', () => {
        expect(gridStepsAt("a: $grid('<c3 - e3>*16')", 3)).toBe('<c3 - e3>*16');
        expect(gridStepsAt('a: $grid()', 3)).toBe('');
        expect(gridStepsAt('a: $grid(s)', 3)).toBeNull();
        expect(gridStepsAt('a: $sine(1)', 3)).toBeNull();
    });
});

const STYLE = {
    bracketSpacing: true,
    printWidth: 80,
    quote: "'",
    tabWidth: 2,
    trailingComma: true,
    useTabs: false,
} as const;

/** `source` with its `$grid` at `|` given `scale`. */
function scaled(source: string, scale: string | null): string | null {
    const at = source.indexOf('|');
    const plain = source.slice(0, at) + source.slice(at + 1);
    const edit = gridOptionEdit(plain, at, 'scale', scale, STYLE);
    return (
        edit && plain.slice(0, edit.start) + edit.text + plain.slice(edit.end)
    );
}

describe('a $grid’s scale', () => {
    test.each([
        [
            "a: $sine(|$grid('<0>*16'))",
            'c(minor)',
            "a: $sine($grid('<0>*16', { scale: 'c(minor)' }))",
        ],
        [
            "a: $sine(|$grid('<0>*16', { lanes: 2 }))",
            'c(minor)',
            "a: $sine($grid('<0>*16', { lanes: 2, scale: 'c(minor)' }))",
        ],
        [
            "a: $sine(|$grid('<0>*16', { scale: 'c(minor)' }))",
            'd(dorian)',
            "a: $sine($grid('<0>*16', { scale: 'd(dorian)' }))",
        ],
        [
            "a: $sine(|$grid('<c3>*16', { scale: 'c(minor)' }))",
            null,
            "a: $sine($grid('<c3>*16'))",
        ],
        [
            "a: $sine(|$grid('<c3>*16', { lanes: 2, scale: 'c(minor)' }))",
            null,
            "a: $sine($grid('<c3>*16', { lanes: 2 }))",
        ],
        [
            'a: $sine(|$grid())',
            'c(major)',
            "a: $sine($grid(``, { scale: 'c(major)' }))",
        ],
    ])('%s with %s', (source, scale, expected) => {
        expect(scaled(source, scale)).toBe(expected);
    });

    test('reads the scale written', () => {
        const source = "a: $sine($grid('<0>*16', { scale: 'c(minor)' }))";
        expect(gridOptionAt(source, source.indexOf('$grid'), 'scale')).toBe(
            'c(minor)',
        );
        expect(gridOptionAt("$grid('<c3>*16')", 0, 'scale')).toBeNull();
    });

    test('leaves a scale already written', () => {
        expect(
            scaled("|$grid('<0>*16', { scale: 'c(minor)' })", 'c(minor)'),
        ).toBeNull();
    });
});

describe('a $grid’s struct', () => {
    const structured = (source: string, struct: string | null) => {
        const at = source.indexOf('|');
        const plain = source.slice(0, at) + source.slice(at + 1);
        const edit = gridOptionEdit(plain, at, 'struct', struct, STYLE);
        return (
            edit &&
            plain.slice(0, edit.start) + edit.text + plain.slice(edit.end)
        );
    };

    test('is written beside the scale, and taken out', () => {
        expect(
            structured(
                "a: $sine(|$grid('<0>*16', { scale: 'c(minor)' }))",
                '<x - x x>*8',
            ),
        ).toBe(
            "a: $sine($grid('<0>*16', { scale: 'c(minor)', struct: '<x - x x>*8' }))",
        );
        expect(
            structured(
                "a: $sine(|$grid('<c3>*16', { struct: '<x>*4' }))",
                null,
            ),
        ).toBe("a: $sine($grid('<c3>*16'))");
    });

    test('on several lines is a template, indented under the call', () => {
        const lines = '<x - x x\n - x - x>*8';
        const source = "  a: $sine(|$grid('<0>*16', { struct: '<x>*4' }))";
        const rewritten = structured(source, lines);
        expect(rewritten).toBe(
            "  a: $sine($grid('<0>*16', { struct: `<x - x x\n   - x - x>*8` }))",
        );
        expect(
            structured(rewritten!.replace('$grid', '|$grid'), lines),
        ).toBeNull();
        expect(structured("|$grid('<0>*16')", lines)).toBe(
            "$grid('<0>*16', { struct: `<x - x x\n - x - x>*8` })",
        );
    });

    test('reads the struct written', () => {
        const source = "$grid('<c3>*16', { struct: '<x ->*2' })";
        expect(gridOptionAt(source, 0, 'struct')).toBe('<x ->*2');
        expect(gridOptionAt("$grid('<c3>*16')", 0, 'struct')).toBeNull();
    });
});
