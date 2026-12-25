import { describe, expect, test } from 'vitest';

import {
    callArguments,
    findControlCalls,
    parseShoreline,
    stringLiteral,
} from '@shoreline/lang';

function calls(source: string) {
    const parsed = parseShoreline(source, { recover: true });
    return findControlCalls(parsed.program).map((c) => {
        const [label] = callArguments(c.call);
        return [c.kind, stringLiteral(label) ?? undefined, c.group];
    });
}

describe('findControlCalls', () => {
    test('free calls belong to the root group', () => {
        expect(
            calls(`$slider('a', 1, 0, 2); $btn('b'); $cGroup('G');`),
        ).toEqual([
            ['$slider', 'a', []],
            ['$btn', 'b', []],
            ['$cGroup', 'G', []],
        ]);
    });

    test('resolves inline and const-bound group arguments', () => {
        expect(
            calls(`
                const g = $cGroup('G');
                const h = $cGroup('H', { group: (g) });
                $toggleBtn('t', false, h);
                $btn('b', $cGroup('J', { group: $cGroup('I') }));
                $slider('s', 1, 0, 2, g);
            `),
        ).toEqual([
            ['$cGroup', 'G', []],
            ['$cGroup', 'H', ['G']],
            ['$toggleBtn', 't', ['G', 'H']],
            ['$btn', 'b', ['I', 'J']],
            ['$cGroup', 'J', ['I']],
            ['$cGroup', 'I', []],
            ['$slider', 's', ['G']],
        ]);
    });

    test('a shorthand group property resolves its binding', () => {
        expect(
            calls(`
                const group = $cGroup('G');
                const h = $cGroup('H', { collapsed: true, group });
                $btn('b', h);
            `),
        ).toEqual([
            ['$cGroup', 'G', []],
            ['$cGroup', 'H', ['G']],
            ['$btn', 'b', ['G', 'H']],
        ]);
    });

    test('a function body can use a group const declared after it', () => {
        expect(
            calls(`
                function voice() { $btn('b', g); }
                const g = $cGroup('G');
                voice();
            `)[0],
        ).toEqual(['$btn', 'b', ['G']]);
    });

    test('a parameter, let, or computed group argument is not reported', () => {
        expect(
            calls(`
                function voice(g) { $btn('a', g); }
                let l = $cGroup('L');
                $btn('b', l);
                const pick = true ? $cGroup('X') : $cGroup('Y');
                $btn('c', pick);
                $btn('d', $cGroup(name));
                $slider('e', 1, 0, 2, someObject.group);
                $cGroup('K', { group: l });
                $cGroup('M', { ...opts });
                $cGroup('N', opts);
            `).filter(
                ([kind, label]) =>
                    kind !== '$cGroup' ||
                    ['K', 'M', 'N'].includes(String(label)),
            ),
        ).toEqual([]);
    });

    test('group methods are not control calls', () => {
        expect(calls(`$cGroup('G').slider('x', 1, 0, 2);`)).toEqual([
            ['$cGroup', 'G', []],
        ]);
    });

    test('an inner binding shadows an outer group', () => {
        expect(
            calls(`
                const g = $cGroup('G');
                function f() { const g = {}; $btn('b', g); }
            `),
        ).toEqual([['$cGroup', 'G', []]]);
    });

    test('params with a computed key, method, or accessor are not resolved', () => {
        expect(
            calls(`
                const g = $cGroup('G');
                $cGroup('A', { ['group']: g });
                $cGroup('B', { get group() { return g; } });
                $cGroup('C', { group() {} });
            `).map(([, label]) => label),
        ).toEqual(['G']);
    });

    test.each([
        [
            'in an earlier statement',
            "k: { $cGroup('A', { group: g := $cGroup('G') }); $sine($slider('s', 1, 0, 5, g)) }",
        ],
        [
            'in an earlier argument',
            "k: $sine($slider('a', 1, 0, 5, g := $cGroup('G'))).amp($slider('s', 1, 0, 5, g))",
        ],
        [
            'in its own argument',
            "k: $sine($slider('s', 1, 0, 5, g := $cGroup('G')))",
        ],
        [
            'as a const',
            "const h = (g := $cGroup('G'))\nk: $sine($slider('s', 1, 0, 5, h))",
        ],
        [
            'in a function',
            "function f() { const h = [g := $cGroup('G')]; return $slider('s', 1, 0, 5, g) }",
        ],
        [
            'in an arrow',
            "const f = () => $sine($slider('s', 1, 0, 5, g := $cGroup('G')))",
        ],
        [
            'in a branch',
            "k: c ? $sine(g := $cGroup('G'), $slider('s', 1, 0, 5, g)) : $sine(1)",
        ],
    ])('a group named with := %s is found', (_where, source) => {
        expect(calls(source).find(([, label]) => label === 's')).toEqual([
            '$slider',
            's',
            ['G'],
        ]);
    });

    test('a group named with := can be the parent of another', () => {
        expect(
            calls(`
                const h = $cGroup('H', { group: g := $cGroup('G') });
                $btn('b', h);
            `).at(-1),
        ).toEqual(['$btn', 'b', ['G', 'H']]);
    });

    test('a := group that is reassigned, or out of reach, is not reported', () => {
        expect(
            calls(`
                const k = [g := $cGroup('G')];
                g = $cGroup('H');
                $btn('a', g);
                const c = true ? (h := $cGroup('I')) : 0;
                $btn('b', h);
            `).filter(([kind]) => kind === '$btn'),
        ).toEqual([]);
    });

    test('a group that refers to itself is not reported', () => {
        expect(
            calls(`const g = $cGroup('G', { group: g }); $btn('b', g);`),
        ).toEqual([]);
    });

    test.each([['g as Group'], ['g!'], ['<Group>g'], ['(g satisfies Group)']])(
        'a group written %s is found',
        (group) => {
            expect(
                calls(`const g = $cGroup('A');\n$btn('b', ${group});`).at(-1),
            ).toEqual(['$btn', 'b', ['A']]);
        },
    );

    test.each([
        "function f($slider) { $slider('a', 1, 0, 5) }",
        "const $slider = f\n$slider('a', 1, 0, 5)",
        "const { $slider } = f\n$slider('a', 1, 0, 5)",
        "function $slider() {}\n$slider('a', 1, 0, 5)",
        "function $slider(a: string): void\nfunction $slider(a: any) {}\n$slider('a', 1, 0, 5)",
        "class $slider {}\n$slider('a', 1, 0, 5)",
        "{ const k = ($slider := f); $slider('a', 1, 0, 5) }",
    ])('a name the patch gives its own value is no control: %s', (source) => {
        expect(calls(source)).toEqual([]);
    });

    test.each([
        'declare const $slider: (...a: any[]) => any',
        'declare let $slider: any',
        'declare var $btn: any, $slider: any',
        'declare function $slider(...a: any[]): any',
        'declare function $slider(a: string): any\ndeclare function $slider(a: number): any',
        'declare class $slider {}',
        'declare enum $slider {}',
        'declare namespace $slider { const a: number }',
        'declare global { const $slider: any }',
        'interface $slider {}',
        'type $slider = 1',
    ])('a name declared only as a type is still the control: %s', (source) => {
        expect(calls(`${source}\nk: $sine($slider('a', 1, 0, 5))`)).toEqual([
            ['$slider', 'a', ['k']],
        ]);
    });

    test.each([
        "($slider)('a', 1, 0, 5)",
        "$slider?.('a', 1, 0, 5)",
        "const s = $slider\ns('a', 1, 0, 5)",
    ])('a slider not called by its plain name is no control: %s', (source) => {
        expect(calls(source)).toEqual([]);
    });
});
