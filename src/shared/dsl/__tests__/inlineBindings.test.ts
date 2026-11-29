import ts from 'typescript';
import { describe, expect, test } from 'vitest';
import { desugarInlineBindings, findInlineBindings } from '../inlineBindings';

const desugar = (source: string) => desugarInlineBindings(ts, source);

/** Each error as the text it covers and the start of its message. */
const errorsOf = (source: string) =>
    findInlineBindings(ts, source).errors.map((e) => [
        source.slice(e.start, e.end),
        e.message.slice(0, 40),
    ]);

describe('desugarInlineBindings', () => {
    test('hoists a binding before its statement and reads it as its name', () => {
        expect(desugar('$sine(seq := $`c e`).amp($perc(seq))').text).toBe(
            'const seq = $`c e`;\n$sine(seq).amp($perc(seq))',
        );
    });

    test('a typed binding keeps its type', () => {
        expect(desugar("$sine(seq: Pattern := $('c e'))").text).toBe(
            "const seq: Pattern = $('c e');\n$sine(seq)",
        );
        expect(
            desugar('$mix(voices: Array<Collection> := [$saw(1)])').text,
        ).toBe('const voices: Array<Collection> = [$saw(1)];\n$mix(voices)');
    });

    test("a statement's label stays a track label", () => {
        expect(desugar("out: seq := $sine('c3')").text).toBe(
            "const seq = $sine('c3');\nout: seq",
        );
        expect(desugar('bass$2: $saw(n := $`c2 e2`).amp($perc(n))').text).toBe(
            'const n = $`c2 e2`;\nbass$2: $saw(n).amp($perc(n))',
        );
    });

    test('a binding inside another is hoisted first', () => {
        expect(desugar('$sine(a := $lpf(b := $saw(1), 2)).amp(b)').text).toBe(
            'const b = $saw(1);\nconst a = $lpf(b, 2);\n$sine(a).amp(b)',
        );
    });

    test('each binding goes before its own statement', () => {
        expect(
            desugar('$sine(a := 1)\nconst x = 2\nout: $saw(b := a)').text,
        ).toBe(
            'const a = 1;\n$sine(a)\nconst x = 2\nconst b = a;\nout: $saw(b)',
        );
    });

    test('a binding in a block goes before its statement there', () => {
        expect(
            desugar('for (const n of [1]) {\n    $sine(v := n)\n}').text,
        ).toBe('for (const n of [1]) {\n    const v = n;\n$sine(v)\n}');
    });

    test('a binding inside a function belongs to its body', () => {
        expect(
            desugar('function voice(n) {\n    return $sine(v := n).amp(v)\n}')
                .text,
        ).toBe(
            'function voice(n) {\n    const v = n;\nreturn $sine(v).amp(v)\n}',
        );
    });

    test("an arrow function's expression body becomes a block that returns it", () => {
        expect(desugar('const f = (n) => $sine(v := n).amp(v)').text).toBe(
            'const f = (n) => { const v = n;\nreturn $sine(v).amp(v) }',
        );
    });

    test('a body without braces is given them', () => {
        expect(desugar('if (x) $sine(a := 1)\nelse $saw(a := 2)').text).toBe(
            'if (x) { const a = 1;\n$sine(a) }\nelse { const a = 2;\n$saw(a) }',
        );
        expect(desugar('for (const n of ns) out: $sine(v := n)').text).toBe(
            'for (const n of ns) { const v = n;\nout: $sine(v) }',
        );
    });

    test("an if's condition and a for's start are hoisted before it", () => {
        expect(desugar('if (c := 1) {}').text).toBe('const c = 1;\nif (c) {}');
        expect(desugar('for (let i = (n := 3); i < n; i++) {}').text).toBe(
            'const n = 3;\nfor (let i = (n); i < n; i++) {}',
        );
    });

    test('a binding in an arrow inside a hoisted value goes into the arrow', () => {
        expect(
            desugar('$mix(vs := ns.map((n) => $saw(v := n).amp(v)))').text,
        ).toBe(
            'const vs = ns.map((n) => { const v = n;\nreturn $saw(v).amp(v) });\n$mix(vs)',
        );
    });

    test("a binding in an expression's branch belongs to that branch", () => {
        expect(desugar('x ? $sine(a := 1).amp(a) : $saw(2)').text).toBe(
            'x ? (() => { const a = 1;\nreturn $sine(a).amp(a) })() : $saw(2)',
        );
        expect(desugar('x && $sine(a := 1)').text).toBe(
            'x && (() => { const a = 1;\nreturn $sine(a) })()',
        );
        expect(desugar('x?.amp(a := 1)').text).toBe(
            'x?.amp((() => { const a = 1;\nreturn a })())',
        );
    });

    test("a branch's binding inside a statement's binding", () => {
        expect(desugar('$sine(f := x ? (a := 1) : 2).amp(f)').text).toBe(
            'const f = x ? (() => { const a = 1;\nreturn (a) })() : 2;\n$sine(f).amp(f)',
        );
    });

    test("an object's key stays its key", () => {
        expect(desugar('$sine(1).track({ gain: g := 2 })').text).toBe(
            'const g = 2;\n$sine(1).track({ gain: g })',
        );
    });

    test("a binding in a ternary's condition is hoisted", () => {
        expect(desugar('$sine((c := 1) ? 2 : 3)').text).toBe(
            'const c = 1;\n$sine((c) ? 2 : 3)',
        );
    });

    test('strings, templates, comments and regexes keep their text', () => {
        for (const source of [
            "const s = 'a := b'",
            'const t = `x ${1} := y`',
            '// a := b\nconst c = 1',
            '/* a := b */',
            'const r = /a:=b/',
        ]) {
            expect(desugar(source)).toMatchObject({ errors: [], text: source });
        }
    });

    test('every run copies the patch or is written for it', () => {
        const source = "out: $sine(seq: Pattern := $('c e')).amp($perc(seq))";
        const { segments, text } = desugar(source);
        expect(segments.reduce((n, s) => n + s.length, 0)).toBe(text.length);
        for (const segment of segments) {
            if (segment.source !== null) {
                expect(
                    text.slice(segment.start, segment.start + segment.length),
                ).toBe(
                    source.slice(
                        segment.source,
                        segment.source + segment.length,
                    ),
                );
            }
        }
    });

    test('a patch without bindings is one run of itself', () => {
        expect(desugar("out: $sine('c3')").segments).toEqual([
            { length: 16, source: 0, start: 0 },
        ]);
    });
});

describe('unsupported bindings', () => {
    test('in a branch of an expression that awaits', () => {
        expect(
            errorsOf(
                'async function f(x) { return x ? $sine(a := await x) : 0 }',
            ),
        ).toEqual([
            ['a := await x', 'Inline bindings (`:=`) are not supported'],
        ]);
    });

    test("in a loop's condition, a parameter's default or a class field", () => {
        expect(errorsOf('while (a := 1) {}')).toHaveLength(1);
        expect(errorsOf('for (;; a := 1) {}')).toHaveLength(1);
        expect(errorsOf('function f(p = (a := 1)) {}')).toHaveLength(1);
        expect(errorsOf('class C { x = (a := 1) }')).toHaveLength(1);
    });

    test('on anything but a name', () => {
        expect(errorsOf('x.y := 1')).toEqual([
            [':=', '`:=` binds a name: write `name := value`'],
        ]);
    });

    test('the messages say what is not supported yet', () => {
        const [error] = findInlineBindings(ts, 'while (a := 1) {}').errors;
        expect(error.message).toMatch(/not supported .* yet/);
    });
});
