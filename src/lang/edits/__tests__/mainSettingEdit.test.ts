import { describe, expect, test } from 'vitest';

import {
    computeSetMainGainEdit,
    computeSetMainOpacityEdit,
    computeSetTempoEdit,
} from '@shoreline/lang';
import { applied } from './trackEdits';

describe.each([
    ['$setMainGain', computeSetMainGainEdit],
    ['$v.setMainOpacity', computeSetMainOpacityEdit],
    ['$setTempo', computeSetTempoEdit],
])('the control that writes %s', (SET, compute) => {
    const master = (source: string, value = 0.4) =>
        applied(source, compute(source, value));

    test('rewrites the number of the call there is', () => {
        expect(master(`${SET}(0.25)\nlead: $sine('c4')`)).toBe(
            `${SET}(0.4)\nlead: $sine('c4')`,
        );
    });

    test.each([
        ['', ''],
        [`lead: $sine('c4')`, '\n'],
        [`lead: $sine('c4')\n`, ''],
        [`// ${SET}(1)\n`, ''],
        [`const f = () => ${SET}(1)`, '\n'],
        [`function f() { ${SET}(1) }`, '\n'],
    ])('%j gains a call at its end', (source, lineBreak) => {
        expect(master(source)).toBe(`${source}${lineBreak}${SET}(0.4)\n`);
    });

    test('rewrites the last of two calls, which is the one in force', () => {
        expect(master(`${SET}(1)\n${SET}(2)`)).toBe(`${SET}(1)\n${SET}(0.4)`);
    });

    test.each([
        [`${SET}?.(1)`, `${SET}?.(0.4)`],
        [`${SET}((1))`, `${SET}((0.4))`],
        [`(${SET}(1))`, `(${SET}(0.4))`],
        [`${SET}(1)!`, `${SET}(0.4)!`],
        [`${SET}(-1);`, `${SET}(0.4);`],
    ])('%s is rewritten', (source, expected) => {
        expect(master(source)).toBe(expected);
    });

    test.each([
        // Whether it runs is up to the code around it.
        `on && ${SET}(1)`,
        `if (on) ${SET}(1)`,
        `if (on) { ${SET}(1) }`,
        `for (const n of [1]) ${SET}(1)`,
        // A value that something else sets.
        `${SET}($sine('1hz'))`,
        `${SET}(level)`,
        `${SET}(1 as any)`,
        `${SET}(...levels)`,
        `${SET}()`,
        // Code that does not parse.
        `${SET}(1`,
        `${SET}(1) foo`,
        'lead: $saw("c2")\n/* unfinished',
        'lead:',
        'lead: a +',
        'lead: await',
        'const x =',
        'if (on)',
        'await',
    ])('%s is left alone', (source) => {
        expect(master(source)).toBeNull();
    });

    test('a name of the patch is not the function', () => {
        const [global] = SET.split('.');
        expect(
            master(`function f(${global}: any) { ${SET}(1) }\n${SET}(2)`),
        ).toBe(`function f(${global}: any) { ${SET}(1) }\n${SET}(0.4)`);
        expect(master(`const ${global} = mine\n${SET}(1)`)).toBeNull();
        expect(master(`const ${global} = mine`)).toBeNull();
    });
});

test('each Main fader writes its own function', () => {
    const source = '$setMainGain(2)\n$v.setMainOpacity(1)\n';
    expect(applied(source, computeSetMainGainEdit(source, 3))).toBe(
        '$setMainGain(3)\n$v.setMainOpacity(1)\n',
    );
    expect(applied(source, computeSetMainOpacityEdit(source, 0.5))).toBe(
        '$setMainGain(2)\n$v.setMainOpacity(0.5)\n',
    );
    // `$v` has other functions, and other values have one of this name.
    const others = '$v.setEndOfChainCb((mix) => mix)\nx.setMainOpacity(1)\n';
    expect(applied(others, computeSetMainOpacityEdit(others, 0.5))).toBe(
        `${others}$v.setMainOpacity(0.5)\n`,
    );
});

test('the opacity is rewritten however `$v` is written', () => {
    for (const fn of [
        '$v?.setMainOpacity',
        '$v!.setMainOpacity',
        "$v['setMainOpacity']",
    ]) {
        const source = `${fn}(1)`;
        expect(applied(source, computeSetMainOpacityEdit(source, 0.5))).toBe(
            `${fn}(0.5)`,
        );
    }
});
