import { describe, expect, test } from 'vitest';
import { PatchPositions } from '@shoreline/lang';
import { compiledPatch } from '../../main/dsl/__tests__/runPatch';
import { run } from './loweringRunner';

describe('an error in a lowered patch is at its place in the patch', () => {
    const helpers = {
        __sl_in: (_name: string, fn: () => unknown) => fn(),
        __sl_void: (_name: string, _callStart: number, fn: () => unknown) => {
            const result = fn();
            if (result !== undefined) {
                throw new Error(
                    `Top-level call to ${_name} must return void; assign it to a track or const`,
                );
            }
        },
        boom: () => {
            throw new Error('kaboom');
        },
        id: (v: unknown) => v,
    };

    /** The text at the topmost patch position of the error `source` throws. */
    function errorAt(source: string, globals: Record<string, unknown>): string {
        const compiled = compiledPatch(source);
        let stack = '';
        try {
            run(compiled.jsCode, globals);
        } catch (error) {
            stack = (error as Error).stack ?? '';
        }
        const [, line, column] = /patch\.js:(\d+):(\d+)/.exec(stack) ?? [];
        // The patch starts on the second line of what runs.
        const at = new PatchPositions(compiled).ofRuntime(
            Number(line) - 1,
            Number(column),
        );
        return at ? source.slice(at.offset) : 'nowhere';
    }

    test.each([
        ['the first line', 'boom(1)', 'boom(1)'],
        ['a track', 'kick: boom(1)', 'boom(1)'],
        ['a later line', 'const x = 1\nkick: boom(x)', 'boom(x)'],
        [
            'a branch name',
            'const f = (x: number): number => {\n    return x > 0 ? boom(y := x + 1) : 0\n}\nkick: f(42)',
            'boom(y := x + 1) : 0\n}\nkick: f(42)',
        ],
        ['inside a value', 'kick: id(a := boom(2))', 'boom(2))'],
        ['after a name', 'kick: id(a := 1, boom(a))', 'boom(a))'],
        [
            'after a branch',
            'kick: id(true ? (a := 1) : 0, boom(1))',
            'boom(1))',
        ],
        [
            'a line after a name',
            'kick: {\n    id(a := 1)\n    boom(a)\n}',
            'boom(a)\n}',
        ],
        [
            'an undefined name in a call over lines',
            'kick: id(\n    1,\n    missing,\n)',
            'missing,\n)',
        ],
        [
            'a tagged template',
            'const tag = undefined\nkick: 1\nlead: tag`x`',
            '`x`',
        ],
        [
            'an arrow body',
            'const f = (n) => (\n    boom(v := n)\n)\nkick: f(1)',
            'boom(v := n)\n)\nkick: f(1)',
        ],
        [
            'a chain over lines',
            'kick: id(o)\n    .first()\n    .boom(1)\n    .last()',
            'boom(1)\n    .last()',
        ],
        [
            'a chain over lines that a call ends',
            'kick: id(o)\n    .gone()\n    .gone()',
            'gone()',
        ],
        [
            'a chain over lines after a name',
            'kick: id(o)\n    .first(a := 1)\n    .boom(a)\n    .last()',
            'boom(a)\n    .last()',
        ],
        [
            'a line after an enum',
            'const _ = {\n    enum E { A, B }\n    boom(E.A)\n}',
            'boom(E.A)\n}',
        ],
        [
            'a line after a namespace',
            'const _ = {\n    namespace N {\n        export const x = 1\n    }\n    boom(N.x)\n}',
            'boom(N.x)\n}',
        ],
        [
            'a namespace',
            'const _ = {\n    namespace N {\n        export const x = boom(y := 1)\n    }\n}',
            'boom(y := 1)\n    }\n}',
        ],
        [
            'a loop without braces',
            'const _ = {\n    for (const x of [1])\n        boom(y := x)\n}',
            'boom(y := x)\n}',
        ],
    ])('%s', (_name, source, text) => {
        const chain = {
            boom: helpers.boom,
            first: () => chain,
            gone: () => undefined,
        };
        expect(errorAt(source, { ...helpers, o: chain })).toBe(text);
    });

    test.each([
        ['S_kick$2: 1', 'S_kick$2: 1'],
        ['lead: 1\nkick: id(a := 2)', 'kick: id(a := 2)'],
    ])('the track call itself, at its label: %s', (source, text) => {
        const last = source.split('\n').length - 1;
        const fails = (index: number, value: unknown) => {
            if (index === last) {
                throw new Error('not a signal');
            }
            return value;
        };
        expect(errorAt(source, { ...helpers, __sl_track: fails })).toBe(text);
    });
});
