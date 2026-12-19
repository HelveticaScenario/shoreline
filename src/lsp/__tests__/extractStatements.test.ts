import { extracts, offersNoExtract } from './extractHarness';
import { startClient } from './sharedClient';

startClient();

extracts('Statements', [
    [
        'that give one name',
        ['«const a = $saw(1)', 'const b = a.lpf(800)»', 'kick: b'],
        {
            function: [
                'function extractedFn() {',
                '  const a = $saw(1)',
                '  const b = a.lpf(800)',
                '  return b',
                '}',
                'const b = extractedFn()',
                'kick: b',
            ],
        },
    ],
    [
        'that give two names',
        ['«const a = $saw(1)', 'const b = a.lpf(800)»', 'kick: b.add(a)'],
        {
            function: [
                'function extractedFn() {',
                '  const a = $saw(1)',
                '  const b = a.lpf(800)',
                '  return { a, b }',
                '}',
                'const { a, b } = extractedFn()',
                'kick: b.add(a)',
            ],
        },
    ],
    [
        'that give none',
        ['«$setTempo(120)', '// faster', '$setTempo(130)»'],
        {
            function: [
                'function extractedFn() {',
                '  $setTempo(120)',
                '  // faster',
                '  $setTempo(130)',
                '}',
                'extractedFn()',
            ],
        },
    ],
    [
        'with a comment above',
        ['«// low', 'const a = 1', 'const c = a + 1»', 'kick: $saw(c)'],
        {
            function: [
                'function extractedFn() {',
                '  // low',
                '  const a = 1',
                '  const c = a + 1',
                '  return c',
                '}',
                'const c = extractedFn()',
                'kick: $saw(c)',
            ],
        },
    ],
    [
        'a loop with its break',
        ['«for (const i of [1]) {', '  if (i) break', '}»'],
        {
            function: [
                'function extractedFn() {',
                '  for (const i of [1]) {',
                '    if (i) break',
                '  }',
                '}',
                'extractedFn()',
            ],
        },
    ],
    [
        'inside a function',
        [
            'const setup = () => {',
            '  «const a = $saw(1)',
            '  const b = a.lpf(800)»',
            '  return b',
            '}',
        ],
        {
            function: [
                'const setup = () => {',
                '  function extractedFn() {',
                '    const a = $saw(1)',
                '    const b = a.lpf(800)',
                '    return b',
                '  }',
                '  const b = extractedFn()',
                '  return b',
                '}',
            ],
        },
    ],
    [
        'that change a name around them',
        [
            'function f() {',
            '  let n = 1',
            '  «n++',
            '  n++»',
            '  return n',
            '}',
        ],
        {
            function: [
                'function f() {',
                '  let n = 1',
                '  function extractedFn() {',
                '    n++',
                '    n++',
                '  }',
                '  extractedFn()',
                '  return n',
                '}',
            ],
        },
    ],
]);

offersNoExtract('Statements a function would change', [
    [
        'a return',
        ['function f(n: number) {', '  «if (n) return 1»', '  return 2', '}'],
    ],
    [
        'a break out of them',
        ['for (const i of [1]) {', '  «if (i) break»', '}'],
    ],
    ['a name that can be set again', ['«let a = 1', 'a = 2»', 'kick: $saw(a)']],
    [
        'a name bound for the rest',
        [
            'const f = () => {',
            '  «$saw(s := 1)',
            '  $saw(s)»',
            '  return $saw(s)',
            '}',
        ],
    ],
    [
        'this',
        [
            'function f(this: any) {',
            '  «const a = this.b',
            '  const c = 2»',
            '  return a + c',
            '}',
        ],
    ],
    [
        'a wait',
        [
            'async function f(p: Promise<number>) {',
            '  «const a = await p',
            '  const c = 2»',
            '  return a + c',
            '}',
        ],
    ],
    [
        'a wait for each value',
        [
            'async function f(all: AsyncIterable<number>) {',
            '  «for await (const n of all) $saw(n)',
            '  $saw(2)»',
            '}',
        ],
    ],
    ['a track', ['«const a = 1', 'kick: $saw(a)»']],
    ['part of one', ['const «a = 1', 'const b» = 2']],
    ['a directive', ["«'use strict'", '$setTempo(1)»']],
]);
