import { extracts, offersNoExtract } from './extractHarness';
import { startClient } from './sharedClient';

startClient();

extracts('Statements', [
    [
        'that give one name',
        [
            'kick: {',
            '  «const a = $saw(1)',
            '  const b = a.lpf(800)»',
            '  b',
            '}',
        ],
        {
            function: [
                'kick: {',
                '  function extractedFn() {',
                '    const a = $saw(1)',
                '    const b = a.lpf(800)',
                '    return b',
                '  }',
                '  const b = extractedFn()',
                '  b',
                '}',
            ],
        },
    ],
    [
        'that give two names',
        [
            'kick: {',
            '  «const a = $saw(1)',
            '  const b = a.lpf(800)»',
            '  b.add(a)',
            '}',
        ],
        {
            function: [
                'kick: {',
                '  function extractedFn() {',
                '    const a = $saw(1)',
                '    const b = a.lpf(800)',
                '    return { a, b }',
                '  }',
                '  const { a, b } = extractedFn()',
                '  b.add(a)',
                '}',
            ],
        },
    ],
    [
        'that give none',
        [
            'const setup = () => {',
            '  «$setTempo(120)',
            '  // faster',
            '  $setTempo(130)»',
            '}',
        ],
        {
            function: [
                'const setup = () => {',
                '  function extractedFn() {',
                '    $setTempo(120)',
                '    // faster',
                '    $setTempo(130)',
                '  }',
                '  extractedFn()',
                '}',
            ],
        },
    ],
    [
        'with a comment above',
        [
            'kick: {',
            '  «// low',
            '  const a = 1',
            '  const c = a + 1»',
            '  $saw(c)',
            '}',
        ],
        {
            function: [
                'kick: {',
                '  function extractedFn() {',
                '    // low',
                '    const a = 1',
                '    const c = a + 1',
                '    return c',
                '  }',
                '  const c = extractedFn()',
                '  $saw(c)',
                '}',
            ],
        },
    ],
    [
        'a loop with its break',
        [
            'const run = () => {',
            '  «for (const i of [1]) {',
            '    if (i) break',
            '  }»',
            '}',
        ],
        {
            function: [
                'const run = () => {',
                '  function extractedFn() {',
                '    for (const i of [1]) {',
                '      if (i) break',
                '    }',
                '  }',
                '  extractedFn()',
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
        ['«$saw(s := 1)', '$saw(s)»', 'kick: $saw(s)'],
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
