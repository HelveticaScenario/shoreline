import { extracts, offersNoExtract } from './extractHarness';
import { startClient } from './sharedClient';

startClient();

extracts('The expression a cursor is on', [
    [
        'inside a pattern, the whole pattern',
        'kick: $saw($`c ¦e g`)',
        {
            constant: ['const extracted = $`c e g`', 'kick: $saw(extracted)'],
            function: [
                'const extractedFn = () => $`c e g`',
                'kick: $saw(extractedFn())',
            ],
        },
    ],
    [
        'on a method name, its call',
        'kick: $saw(1).l¦pf(800)',
        {
            constant: ['const extracted = $saw(1).lpf(800)', 'kick: extracted'],
            function: [
                'const extractedFn = () => $saw(1).lpf(800)',
                'kick: extractedFn()',
            ],
        },
    ],
    [
        'on a called name, its call',
        'kick: $sa¦w($sine(2))',
        {
            constant: ['const extracted = $saw($sine(2))', 'kick: extracted'],
            function: [
                'const extractedFn = () => $saw($sine(2))',
                'kick: extractedFn()',
            ],
        },
    ],
    [
        'inside a template string, the string',
        'const s = `a${1}¦b`',
        {
            constant: ['const extracted = `a${1}b`', 'const s = extracted'],
            function: [
                'const extractedFn = () => `a${1}b`',
                'const s = extractedFn()',
            ],
        },
    ],
    [
        'between the parts of a sum, the sum',
        'const a = 1 +¦ 2 * 3',
        {
            constant: ['const extracted = 1 + 2 * 3', 'const a = extracted'],
            function: [
                'const extractedFn = () => 1 + 2 * 3',
                'const a = extractedFn()',
            ],
        },
    ],
    [
        'right after a value',
        ["const g = $cGroup('G')", "const a = $btn('go', g¦)"],
        {
            constant: [
                "const g = $cGroup('G')",
                "const extracted = $btn('go', g)",
                'const a = extracted',
            ],
            function: [
                "const g = $cGroup('G')",
                "const extractedFn = () => $btn('go', g)",
                'const a = extractedFn()',
            ],
        },
    ],
    [
        'on a property that is written, the assignment',
        ['const f = () => {', '  const o = { a: 1 }', '  o.¦a = 3', '}'],
        {
            constant: [
                'const f = () => {',
                '  const o = { a: 1 }',
                '  const extracted = (o.a = 3)',
                '}',
            ],
            function: [
                'const f = () => {',
                '  const o = { a: 1 }',
                '  function extractedFn() {',
                '    return (o.a = 3)',
                '  }',
                '  extractedFn()',
                '}',
            ],
        },
    ],
    [
        'on an object that is written, the assignment',
        ['const f = () => {', '  const o = { a: 1 }', '  ¦o.a = 3', '}'],
        {
            constant: [
                'const f = () => {',
                '  const o = { a: 1 }',
                '  const extracted = (o.a = 3)',
                '}',
            ],
            function: [
                'const f = () => {',
                '  const o = { a: 1 }',
                '  function extractedFn() {',
                '    return (o.a = 3)',
                '  }',
                '  extractedFn()',
                '}',
            ],
        },
    ],
    [
        'on a list that is written, the assignment',
        ['const f = () => {', '  const xs = [1]', '  x¦s[0] = 2', '}'],
        {
            constant: [
                'const f = () => {',
                '  const xs = [1]',
                '  const extracted = (xs[0] = 2)',
                '}',
            ],
            function: [
                'const f = () => {',
                '  const xs = [1]',
                '  function extractedFn() {',
                '    return (xs[0] = 2)',
                '  }',
                '  extractedFn()',
                '}',
            ],
        },
    ],
    [
        'on a property that is counted up, the update',
        ['const f = () => {', '  const o = { n: 1 }', '  o.¦n++', '}'],
        {
            constant: [
                'const f = () => {',
                '  const o = { n: 1 }',
                '  const extracted = o.n++',
                '}',
            ],
            function: [
                'const f = () => {',
                '  const o = { n: 1 }',
                '  function extractedFn() {',
                '    return o.n++',
                '  }',
                '  extractedFn()',
                '}',
            ],
        },
    ],
    [
        'on a property that is deleted, the deletion',
        [
            'const f = () => {',
            '  const o: any = { a: 1 }',
            '  delete o.¦a',
            '}',
        ],
        {
            constant: [
                'const f = () => {',
                '  const o: any = { a: 1 }',
                '  const extracted = delete o.a',
                '}',
            ],
            function: [
                'const f = () => {',
                '  const o: any = { a: 1 }',
                '  function extractedFn() {',
                '    return delete o.a',
                '  }',
                '  extractedFn()',
                '}',
            ],
        },
    ],
    [
        'on a property a list is taken apart into, the assignment',
        ['const o = { a: 1 }', 'const z = ([o.¦a] = [2])'],
        {
            constant: [
                'const o = { a: 1 }',
                'const extracted = ([o.a] = [2])',
                'const z = extracted',
            ],
            function: [
                'const o = { a: 1 }',
                'const extractedFn = () => ([o.a] = [2])',
                'const z = extractedFn()',
            ],
        },
    ],
    [
        'inside a tagged template, the call',
        ['const tag = (...parts: any[]) => parts', 'const t = tag`a${1}¦b`'],
        {
            constant: [
                'const tag = (...parts: any[]) => parts',
                'const extracted = tag`a${1}b`',
                'const t = extracted',
            ],
            function: [
                'const tag = (...parts: any[]) => parts',
                'const extractedFn = () => tag`a${1}b`',
                'const t = extractedFn()',
            ],
        },
    ],
]);

offersNoExtract('Nothing a cursor is on', [
    [
        'the target of a loop',
        ['const o = { a: 1 }', 'for (o.¦a of [1]) $setTempo(1)'],
    ],
    ['a declared name', 'const ¦v = $setTempo(1)'],
    ['an if', '¦if ($setTempo(1)) $setTempo(2)'],
]);
