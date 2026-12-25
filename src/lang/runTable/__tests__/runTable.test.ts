import vm from 'node:vm';
import { describe, expect, test } from 'vitest';
import { extractControls } from '@shoreline/lang';
import { DOC_EXAMPLES } from '../../__tests__/docExamples';
import { runTable } from './runTableHarness';

describe('modules', () => {
    test.each([
        [
            'declares the type of',
            'declare function $sine(f: number): any',
            'module',
        ],
        ['gives its own value', 'function $sine(f: number) {}', 'other'],
    ])('a patch that %s a name calls the %s', (_, declaration, kind) => {
        const { calls } = runTable(`${declaration}\n$sine(2)`);
        expect(calls.map((call) => call.kind)).toEqual([kind]);
    });
});

describe('call anchors', () => {
    /** Where V8 says the script calls `f`, as an offset into it. */
    function v8Anchor(source: string): number | undefined {
        let anchor: number | undefined;
        const f = function () {
            const { stack } = new Error();
            const at = /patch\.js:1:(\d+)/.exec(stack ?? '');
            anchor = at ? Number(at[1]) - 1 : undefined;
            return f;
        };
        Object.assign(f, { f });
        vm.runInNewContext(source, { f }, { filename: 'patch.js' });
        return anchor;
    }

    test.each([
        '  f()',
        'f /* a */ ()',
        'f(...[1])',
        'f.f()',
        'f . f ()',
        'f?.f()',
        'f.f.f()',
        'f?.f.f()',
        'f`a`',
        'f.f `a`',
        ' new f()',
        'new f',
        'new f.f()',
        '!f()',
    ])('%s is keyed where V8 places it', (source) => {
        expect(runTable(source).calls.map((c) => c.anchor)).toEqual([
            v8Anchor(source),
        ]);
    });

    test.each([
        "f['f']()",
        'f?.()',
        'f.f?.()',
        '(f)()',
        '(f.f)()',
        '(0, f)()',
        '(x := f)()',
        'f!()',
    ])('%s is not in the table', (source) => {
        expect(runTable(source).calls).toEqual([]);
    });

    test('a call in an unkeyed call keeps its own place', () => {
        expect(runTable('f()()').calls.map((c) => [c.anchor, c.end])).toEqual([
            [0, 3],
        ]);
    });
});

describe('the table', () => {
    test('gives each call the line of its end', () => {
        const source = "$sine('c4')\r\n  .scope({\r\n  })\r$out()";
        expect(
            runTable(source).calls.map(({ end, endLine, kind, start }) => [
                source.slice(start, end),
                kind,
                endLine,
            ]),
        ).toEqual([
            ["$sine('c4')", 'module', 1],
            ["$sine('c4')\r\n  .scope({\r\n  })", 'other', 3],
            ['$out()', 'other', 4],
        ]);
    });

    test('finds calls in every TypeScript form that runs', () => {
        const source = [
            'namespace N { export const a = $saw(1) }',
            'enum E { A = f() }',
            'class C { constructor(private x = $saw(2)) {} static { $saw(3) } }',
            'kick: $saw<number>(4)',
        ].join('\n');
        expect(
            runTable(source)
                .calls.filter((c) => c.kind === 'module')
                .map(({ end, start }) => source.slice(start, end)),
        ).toEqual(['$saw(1)', '$saw(2)', '$saw(3)', '$saw<number>(4)']);
    });

    test('is plain data, sorted, with one call per place, for every example', () => {
        expect(DOC_EXAMPLES).not.toEqual([]);
        for (const { code, title } of DOC_EXAMPLES) {
            const table = runTable(code);
            expect(structuredClone(table), title).toEqual(table);
            expect(JSON.parse(JSON.stringify(table)), title).toEqual(table);
            const anchors = table.calls.map((c) => c.anchor);
            expect(anchors, title).toEqual(
                [...new Set(anchors)].sort((a, b) => a - b),
            );
            expect(table.controlErrors, title).toEqual([]);
        }
    });

    test('an option named like an object built-in survives the trip', () => {
        const source = '$sine(0, { __proto__: 1, constructor: 2 })';
        const [call] = structuredClone(runTable(source)).calls;
        expect(Object.keys(call.args).sort()).toEqual([
            '__proto__',
            'constructor',
            'freq',
        ]);
    });

    test('leaves out a statement that does not parse', () => {
        expect(runTable("$slider('a', x, 0,\n$sine(")).toEqual({
            bindings: [],
            calls: [],
            controlErrors: [],
            controls: [],
            interpolations: [],
        });
    });
});

describe('controls', () => {
    const refused = (source: string) =>
        runTable(source).controlErrors.map(
            ({ end, message, start }) =>
                `${source.slice(start, end)}: ${message}`,
        );

    test.each([
        [
            '$slider(n, 1, 0, 5)',
            'n: $slider() label (argument 1) must be a string literal',
        ],
        [
            '$btn(`Kick ${n}`)',
            '`Kick ${n}`: $btn() label (argument 1) must be a string literal',
        ],
        [
            "$slider('a', v, 0, 5)",
            'v: $slider() value (argument 2) must be a numeric or string literal',
        ],
        [
            "$slider('a', 1, +1, 5)",
            '+1: $slider() min (argument 3) must be a numeric or string literal',
        ],
        [
            "$slider('a', 1, 0, 2 + 3)",
            '2 + 3: $slider() max (argument 4) must be a numeric or string literal',
        ],
        [
            "$toggleBtn('a', 1)",
            '1: $toggleBtn() initial state (argument 2) must be a true or false literal',
        ],
        [
            "$cGroup('a', { collapsed: 1 })",
            'collapsed: 1: $cGroup() collapsed must be a true or false literal',
        ],
        [
            "$cGroup('a', { 'collapsed': c })",
            "'collapsed': c: $cGroup() collapsed must be a true or false literal",
        ],
        [
            "$cGroup('a', { collapsed })",
            'collapsed: $cGroup() collapsed must be a true or false literal',
        ],
        [
            "$cGroup('a', { collapsed() {} })",
            'collapsed() {}: $cGroup() collapsed must be a true or false literal',
        ],
        ...[
            '{ collapsed: false } as any',
            '{ collapsed: false }!',
            '{} satisfies object',
            '<any>{}',
            'p := { collapsed: false }',
        ].map((params) => [
            `$cGroup('a', ${params})`,
            `${params}: $cGroup() params (argument 2) must be a plain object literal, without a cast or a name`,
        ]),
        [
            "$slider('a' as string, 1, 0, 2)",
            "'a' as string: $slider() label (argument 1) must be a string literal",
        ],
        [
            "$slider('a'!, 1, 0, 2)",
            "'a'!: $slider() label (argument 1) must be a string literal",
        ],
        [
            "$slider('a', 1 as number, 0, 2)",
            '1 as number: $slider() value (argument 2) must be a numeric or string literal',
        ],
        [
            "$slider('a', v := 1, 0, 2)",
            'v := 1: $slider() value (argument 2) must be a numeric or string literal',
        ],
    ])('%s is refused at the argument', (source, error) => {
        expect(refused(source)).toEqual([error]);
    });

    test('params the panel cannot read are refused once, at the group', () => {
        const source =
            "const g = $cGroup('G', { collapsed: false } as any)\nk: $sine($slider('a', 1, 0, 5, g))";
        expect(extractControls(source)).toEqual({
            buttons: [],
            groups: [],
            sliders: [],
        });
        expect(refused(source)).toEqual([
            '{ collapsed: false } as any: $cGroup() params (argument 2) must be a plain object literal, without a cast or a name',
        ]);
    });

    test('a control whose group only a run can tell has its arguments checked', () => {
        expect(refused('function f(g) { $btn(name, g) }')).toEqual([
            'name: $btn() label (argument 1) must be a string literal',
        ]);
    });

    test('a wrong argument is an SL1005 error', () => {
        expect(runTable('$btn(name)').controlErrors).toEqual([
            {
                code: 'SL1005',
                end: 9,
                message: '$btn() label (argument 1) must be a string literal',
                start: 5,
            },
        ]);
    });

    test('every wrong argument is named', () => {
        expect(refused('$slider(a, b, 0, c)')).toHaveLength(3);
    });

    test.each([
        "$slider('a', -1, -2, -0.5)",
        "$slider(`a`, 'c3', `c2`, 'c5', g)",
        "$slider(('a'), (1), 0, 2)",
        "$btn('a')",
        "$toggleBtn('a', true)",
        "$cGroup('a', { collapsed: false })",
        "$cGroup('a', ({ 'collapsed': true, group }))",
        "$cGroup('a', {})",
        'const ui = { slider: (x) => x }\nui.slider(440)',
        'function f($slider) { $slider(x, y) }',
    ])('%s is allowed', (source) => {
        expect(refused(source)).toEqual([]);
    });

    test('a control the table refuses is never shown as a working control', () => {
        for (const source of [
            "$slider('a' as string, 1, 0, 2)",
            "$slider('a', 1 as number, 0, 2)",
            "$slider('a', 1!, 0, 2)",
            "$toggleBtn('a', true as boolean)",
        ]) {
            const { buttons, sliders } = extractControls(source);
            expect(refused(source)).toHaveLength(1);
            expect(
                [...sliders, ...buttons].filter((c) => !('incomplete' in c)),
            ).toEqual([]);
        }
    });

    test('a control is keyed where its call is, with its group', () => {
        const { calls, controls } = runTable(
            "const g = $cGroup('A')\n$slider('s', 1, 0, 5, g)",
        );
        expect(calls.map((c) => c.anchor)).toEqual([10, 23]);
        expect(controls).toEqual([
            { anchor: 10, group: [] },
            { anchor: 23, group: ['A'] },
        ]);
    });

    test.each([
        ["($slider)('s', 1, 0, 5)", []],
        ["$slider?.('s', 1, 0, 5)", []],
        ["const s = $slider\ns('s', 1, 0, 5)", []],
        // The group may be another one by the time the slider is made.
        ["let g = $cGroup('A')\n$slider('s', 1, 0, 5, g)", [8]],
    ])('no control stands at the slider of %s', (source, anchors) => {
        expect(runTable(source).controls.map((c) => c.anchor)).toEqual(anchors);
    });
});
