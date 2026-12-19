import { describe, expect, test } from 'vitest';
import { PatchPositions } from '@shoreline/lang';
import type { ScopeWithLocation } from '../GraphBuilder';
import {
    argumentTexts,
    compiledPatch,
    runFailure,
    runPatch,
    wordAt,
} from './runPatch';

const lines = (...text: string[]) => text.join('\n');

describe('a patch', () => {
    test('an error line and a module are placed in the patch', () => {
        const source = lines(
            '// first',
            'const f: number = 220',
            'kick: $sine(',
            '  f,',
            ').amp(',
            '  $perc(g := $`1 0`),',
            ')',
        );
        const { sourceLocationMap } = runPatch(source);
        expect(
            [...sourceLocationMap.values()].map((at) => [
                at.line,
                wordAt(source, at.offset),
            ]),
        ).toEqual([
            [3, '$sine'],
            [6, '`'],
            [6, '$perc'],
            [5, 'amp'],
        ]);
        expect(runFailure(`${source}\nhat: $saw(\n  nope,\n)`)).toBe(
            'DSL execution error: nope is not defined (line 9)',
        );
    });

    test("a track's signal is placed where its value starts", () => {
        const source = lines(
            'a: /* note */ (',
            '  seq := $`c e`',
            ').fast(2)',
            'b: (x := $`c e`).fast(2)',
        );
        const { outputResolutions } = runPatch(source);
        expect(
            outputResolutions.map((at) => wordAt(source, at.callAnchor)),
        ).toEqual(['(', '(']);
    });

    test.each([
        ['a string', "a: $saw('c2')", ["'c2'"]],
        ['a number', 'a: $saw(1.25)', ['1.25']],
        ['a pattern', 'a: $sine($`c4 e4 g4`)', ['`c4 e4 g4`']],
        ['a := pattern', 'a: $sine(seq := $`c4 e4`)', ['`c4 e4`']],
        ['an array', "a: $saw(['c2', 'e2'])", ["'c2'", "'e2'"]],
    ])('%s keeps its whole span', (_what, source, texts) => {
        expect(argumentTexts(source)).toEqual(texts);
    });

    test('a value in a pattern leads to the whole of what its name holds', () => {
        const source = "const root = 'c4'\na: $sine($`${root} e4`)";
        const { interpolationResolutions } = runPatch(source);
        const [[key, [part]]] = Object.entries(interpolationResolutions);
        const [start, end] = key.split(':').map(Number);
        expect(source.slice(start, end)).toBe('`${root} e4`');
        const { constLiteralSpan: held } = part;
        expect(source.slice(held.start, held.end)).toBe("'c4'");
    });

    test('a pattern used twice keeps one span', () => {
        const source = lines(
            '/* pad */ const seq = $`c e g`',
            'a: seq.fast(2)',
            'b: $saw(seq)',
            'c: $sine(seq)',
        );
        const spans: { start: number; end: number }[] = [];
        JSON.stringify(runPatch(source).patch, (key, value) => {
            if (key === 'argument_span') {
                spans.push(value);
            } else if (key === 'argument_spans') {
                spans.push(value[0]);
            }
            return value as unknown;
        });
        expect(spans.length).toBeGreaterThan(2);
        for (const { end, start } of spans) {
            expect(source.slice(start, end)).toBe('`c e g`');
        }
    });

    test('a call ends on a line', () => {
        const source = lines(
            'a: $sine(',
            '  $slider(',
            "    'freq',",
            '    1, 0, 5,',
            '  ),',
            ').scope()',
        );
        const { callEndLines, patch, sliders } = runPatch(source);
        const [scope] = patch.scopes as ScopeWithLocation[];
        const ends = [sliders[0], scope].map(({ sourceLocation: at }) => [
            at!.line,
            callEndLines[at!.offset],
        ]);
        expect(ends).toEqual([
            [2, 5],
            [6, 6],
        ]);
    });

    test.each([
        'a: ((S)).amp(2)',
        'a: (S as any).amp(2)',
        'a: ((S as any) as any)?.amp(2)',
        'a: (S as any)[0]',
        'a: (S) ? $sine("c") : 1',
        '\uFEFFa: $sine(S)',
    ])('a control in %j is at its call', (form) => {
        const source = form.replace('S', "$slider('x', 1, 0, 5)");
        const [slider] = runPatch(source).sliders;
        expect(wordAt(source, slider.sourceLocation!.offset)).toBe('$slider');
    });

    test('an error in a value in parentheses has the line of its call', () => {
        const value = lines('(', '  $perc(`1 1`) as any', ')');
        for (const source of [
            `a: ${value}.amp(2)`,
            `const v = ${value} || 1`,
        ]) {
            expect(runFailure(source)).toMatch(/^.*\$perc at line 2:/);
        }
    });

    test.each([
        ['CRLF', '\r\n'],
        ['CR', '\r'],
        ['LF', '\n'],
    ])('%s line breaks count as the editor counts them', (_breaks, eol) => {
        const source = [
            '/* a',
            'b */ const t = `x',
            'y`',
            'kick: $sine($slider("freq", 1, 0, 5))',
            'nope()',
        ].join(eol);
        expect(runFailure(source)).toMatch(/nope .*\(line 5\)$/);
        const [slider] = runPatch(source.replace('nope()', '')).sliders;
        expect(slider.sourceLocation).toMatchObject({ column: 13, line: 4 });
    });

    test('a name declared twice is refused at the second', () => {
        expect(runFailure('const a = 1\n\nconst a = 3\n')).toMatch(
            /'a' has already been declared \(line 3\)$/,
        );
    });

    test("a message with a line of the patch's own making is left alone", () => {
        expect(
            runFailure(
                'a: 1\n\nconst _ = (() => { throw new Error("see (line 40)") })()',
            ),
        ).toBe('DSL execution error: see (line 40)');
    });
});

describe('a place in the patch', () => {
    const source = "// a\na: $sine(\n  'c4')";
    const positions = new PatchPositions(compiledPatch(source));

    test('has its line and column', () => {
        expect(positions.at(source.indexOf('$sine'))).toEqual({
            column: 4,
            line: 2,
            offset: 8,
        });
    });

    test('outside the script is none', () => {
        expect(positions.ofRuntime(0, 1)).toBeUndefined();
        expect(positions.ofRuntime(99, 1)).toBeUndefined();
    });

    test('names the call there', () => {
        const call = positions.callAt(positions.at(source.indexOf('$sine')));
        expect(call?.args).toEqual({ freq: { end: 21, start: 17 } });
    });
});
