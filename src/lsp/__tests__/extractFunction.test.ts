import { expect, test } from 'vitest';
import { extractActions, extracts, selectionIn } from './extractHarness';
import { applyCodeAction } from './lspTestHarness';
import { client, startClient } from './sharedClient';

startClient();

extracts('Parameters are the names it cannot see', [
    [
        'a parameter, with its type',
        'kick: $saw([0, 7].map((v) => «v + 1»))',
        {
            constant: [
                'kick: $saw(',
                '  [0, 7].map((v) => {',
                '    const extracted = v + 1',
                '    return extracted',
                '  }),',
                ')',
            ],
            function: [
                'const extractedFn = (v: number) => v + 1',
                'kick: $saw([0, 7].map((v) => extractedFn(v)))',
            ],
        },
    ],
    [
        'not a top-level name',
        ['const freq = 220', 'kick: $saw(«freq * 2»)'],
        {
            constant: [
                'const freq = 220',
                'const extracted = freq * 2',
                'kick: $saw(extracted)',
            ],
            function: [
                'const freq = 220',
                'const extractedFn = () => freq * 2',
                'kick: $saw(extractedFn())',
            ],
        },
    ],
    [
        'a name that starts with a dollar',
        'const f = ($x: number) => «$x * 2»',
        {
            constant: [
                'const f = ($x: number) => {',
                '  const extracted = $x * 2',
                '  return extracted',
                '}',
            ],
            function: [
                'const extractedFn = ($x: number) => $x * 2',
                'const f = ($x: number) => extractedFn($x)',
            ],
        },
    ],
    [
        'a name that a track also has',
        ['const g = (kick: Collection) => «kick.amp(2)»', 'kick: $saw(1)'],
        {
            constant: [
                'const g = (kick: Collection) => {',
                '  const extracted = kick.amp(2)',
                '  return extracted',
                '}',
                'kick: $saw(1)',
            ],
            function: [
                'const extractedFn = (kick: Collection) => kick.amp(2)',
                'const g = (kick: Collection) => extractedFn(kick)',
                'kick: $saw(1)',
            ],
        },
    ],
    [
        'a name that the code inside also has',
        'const f = (n: number) => «[1].map((n) => n).concat(n)»',
        {
            constant: [
                'const f = (n: number) => {',
                '  const extracted = [1].map((n) => n).concat(n)',
                '  return extracted',
                '}',
            ],
            function: [
                'const extractedFn = (n: number) =>',
                '  [1].map((n) => n).concat(n)',
                'const f = (n: number) => extractedFn(n)',
            ],
        },
    ],
    [
        'a destructured name',
        'const q = ({ a }: { a: number }) => «a + 1»',
        {
            constant: [
                'const q = ({ a }: { a: number }) => {',
                '  const extracted = a + 1',
                '  return extracted',
                '}',
            ],
            function: [
                'const extractedFn = (a: number) => a + 1',
                'const q = ({ a }: { a: number }) => extractedFn(a)',
            ],
        },
    ],
    [
        'an untyped name',
        'const f = (x) => «x * 2»',
        {
            constant: [
                'const f = (x) => {',
                '  const extracted = x * 2',
                '  return extracted',
                '}',
            ],
            function: [
                'const extractedFn = (x) => x * 2',
                'const f = (x) => extractedFn(x)',
            ],
        },
    ],
    [
        "a parameter's default",
        'const f = (a: number, b = «a * 2») => b',
        {
            function: [
                'const extractedFn = (a: number) => a * 2',
                'const f = (a: number, b = extractedFn(a)) => b',
            ],
        },
    ],
    [
        'a name that is set later, seen where it is',
        [
            'const go = (x: number) => {',
            '  x = 2',
            '  return [1].map(() => «x + 1»)',
            '}',
        ],
        {
            constant: [
                'const go = (x: number) => {',
                '  x = 2',
                '  return [1].map(() => {',
                '    const extracted = x + 1',
                '    return extracted',
                '  })',
                '}',
            ],
            function: [
                'const go = (x: number) => {',
                '  x = 2',
                '  function extractedFn() {',
                '    return x + 1',
                '  }',
                '  return [1].map(() => extractedFn())',
                '}',
            ],
        },
    ],
    [
        'a name declared below, seen where it is',
        [
            'const g = (n: number) => {',
            '  const z = [n].map((v) => «v + n + z2»)',
            '  const z2 = 1',
            '  return z',
            '}',
        ],
        {
            constant: [
                'const g = (n: number) => {',
                '  const z = [n].map((v) => {',
                '    const extracted = v + n + z2',
                '    return extracted',
                '  })',
                '  const z2 = 1',
                '  return z',
                '}',
            ],
            function: [
                'const g = (n: number) => {',
                '  function extractedFn(v: number) {',
                '    return v + n + z2',
                '  }',
                '  const z = [n].map((v) => extractedFn(v))',
                '  const z2 = 1',
                '  return z',
                '}',
            ],
        },
    ],
    [
        'a name bound on its track line',
        ['kick: $saw(a := 2).lpf(«$saw(a)»)'],
        {
            function: [
                'const extractedFn = (a: 2) => $saw(a)',
                'kick: $saw(a := 2).lpf(extractedFn(a))',
            ],
        },
    ],
]);

test('right after an edit, its parameters are the names the edit made', async () => {
    const uri = 'file:///extract-after-edit.sl';
    client.open(uri, '');
    await client.diagnostics(uri);
    for (let version = 2; version < 7; version++) {
        const { range, source } = selectionIn(
            `const f = (v${version}) => «v${version} * 2»`,
        );
        client.change(uri, source, version);
        const [action] = await extractActions(uri, range, 'function');
        const { text } = await applyCodeAction(client, uri, action);
        expect(text).toBe(
            `const extractedFn = (v${version}) => v${version} * 2\n` +
                `const f = (v${version}) => extractedFn(v${version})`,
        );
    }
    client.close(uri);
});
