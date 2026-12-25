import { extracts } from './extractHarness';
import { startClient } from './sharedClient';

startClient();

extracts('Only the lines that change are formatted', [
    [
        'among hand-laid-out lines',
        [
            'enum E { A = 1 }',
            's_lead:    $saw( "c2" )',
            'kick:   $saw(«1 + 2»)  // keep',
            'lead:    $sine( 2 )',
        ],
        {
            constant: [
                'enum E { A = 1 }',
                's_lead:    $saw( "c2" )',
                'const extracted = 1 + 2',
                'kick: $saw(extracted)  // keep',
                'lead:    $sine( 2 )',
            ],
            function: [
                'enum E { A = 1 }',
                's_lead:    $saw( "c2" )',
                'function extractedFn() {',
                '  return 1 + 2',
                '}',
                'kick: $saw(extractedFn())  // keep',
                'lead:    $sine( 2 )',
            ],
        },
    ],
    [
        'in a call over several lines',
        ['kick: $saw(', '  1,', ').lpf(', '  // cutoff', '  «400 * 2»,', ')'],
        {
            constant: [
                'const extracted = 400 * 2',
                'kick: $saw(1).lpf(',
                '  // cutoff',
                '  extracted,',
                ')',
            ],
            function: [
                'function extractedFn() {',
                '  return 400 * 2',
                '}',
                'kick: $saw(1).lpf(',
                '  // cutoff',
                '  extractedFn(),',
                ')',
            ],
        },
    ],
    [
        'on a line with other statements',
        'const a = 1; function g() { return a + «220» }',
        {
            constant:
                'const a = 1; function g() { const extracted = 220; return a + extracted }',
            function:
                'const a = 1; function g() { function extractedFn() { return 220; } return a + extractedFn() }',
        },
    ],
    [
        'at its own indent',
        ['{', '    $setTempo( 1 )', '    $setTempo(«1 + 2»)', '}'],
        {
            constant: [
                '{',
                '  $setTempo(1)',
                '  const extracted = 1 + 2',
                '  $setTempo(extracted)',
                '}',
            ],
            function: [
                '{',
                '  $setTempo(1)',
                '  function extractedFn() {',
                '    return 1 + 2',
                '  }',
                '  $setTempo(extractedFn())',
                '}',
            ],
        },
    ],
    [
        'below a tab',
        ['{', '\t$setTempo(«1 + 2»)', '}'],
        {
            constant: [
                '{',
                '  const extracted = 1 + 2',
                '  $setTempo(extracted)',
                '}',
            ],
            function: [
                '{',
                '  function extractedFn() {',
                '    return 1 + 2',
                '  }',
                '  $setTempo(extractedFn())',
                '}',
            ],
        },
    ],
    [
        'with CRLF line ends',
        'const a = 1\r\nkick: $saw(«a + 2»)\r\n',
        {
            constant:
                'const a = 1\r\nconst extracted = a + 2\r\nkick: $saw(extracted)\r\n',
            function:
                'const a = 1\r\nfunction extractedFn() {\r\n  return a + 2\r\n}\r\nkick: $saw(extractedFn())\r\n',
        },
    ],
    [
        'past an emoji',
        ['// 🎹🎹', "kick: $noise('white').gain(/* 🎹 */ «1 + 2»)"],
        {
            constant: [
                '// 🎹🎹',
                'const extracted = 1 + 2',
                "kick: $noise('white').gain(/* 🎹 */ extracted)",
            ],
            function: [
                '// 🎹🎹',
                'function extractedFn() {',
                '  return 1 + 2',
                '}',
                "kick: $noise('white').gain(/* 🎹 */ extractedFn())",
            ],
        },
    ],
]);

extracts('Comments stay with their code', [
    [
        'above its statement',
        ['const b = 1', '// about the kick', 'kick: $saw(«b + 2»)'],
        {
            constant: [
                'const b = 1',
                'const extracted = b + 2',
                '// about the kick',
                'kick: $saw(extracted)',
            ],
            function: [
                'const b = 1',
                'function extractedFn() {',
                '  return b + 2',
                '}',
                '// about the kick',
                'kick: $saw(extractedFn())',
            ],
        },
    ],
    [
        'that opens the patch',
        ['// my patch', 'kick: $saw(«1 + 2»)'],
        {
            constant: [
                '// my patch',
                'const extracted = 1 + 2',
                'kick: $saw(extracted)',
            ],
            function: [
                '// my patch',
                'function extractedFn() {',
                '  return 1 + 2',
                '}',
                'kick: $saw(extractedFn())',
            ],
        },
    ],
    [
        'that steers the checker',
        ['// @ts-ignore', 'kick: $saw(«1 + 2»).nope()'],
        {
            constant: [
                'const extracted = 1 + 2',
                '// @ts-ignore',
                'kick: $saw(extracted).nope()',
            ],
            function: [
                'function extractedFn() {',
                '  return 1 + 2',
                '}',
                '// @ts-ignore',
                'kick: $saw(extractedFn()).nope()',
            ],
        },
    ],
    [
        'next to the value',
        'kick: $saw(/* pitch */ «1 + 1»)',
        {
            constant: [
                'const extracted = 1 + 1',
                'kick: $saw(/* pitch */ extracted)',
            ],
            function: [
                'function extractedFn() {',
                '  return 1 + 1',
                '}',
                'kick: $saw(/* pitch */ extractedFn())',
            ],
        },
    ],
]);

extracts('A comment before the end of a statement', [
    [
        'on its line',
        '«console.log(1 + 2)» /* keep */;',
        {
            constant: 'const extracted = console.log(1 + 2) /* keep */',
            function: [
                'function extractedFn() {',
                '  return console.log(1 + 2)',
                '}',
                'extractedFn() /* keep */',
            ],
        },
    ],
    [
        'with the semicolon below it',
        ['«console.log(1 + 2)» // keep', ';'],
        {
            constant: 'const extracted = console.log(1 + 2) // keep',
            function: [
                'function extractedFn() {',
                '  return console.log(1 + 2)',
                '}',
                'extractedFn() // keep',
            ],
        },
    ],
    [
        'in an if with no braces',
        ['let n = 1', 'if (n) «console.log(1)» /* keep */;'],
        {
            constant: [
                'let n = 1',
                'if (n) {',
                '  const extracted = console.log(1) /* keep */',
                '}',
            ],
            function: [
                'let n = 1',
                'function extractedFn() {',
                '  return console.log(1)',
                '}',
                'if (n) extractedFn() /* keep */',
            ],
        },
    ],
]);

extracts('A semicolon that starts a line stays in front', [
    [
        'of a list',
        ['const x = 1', ';[«x + 1»].map((y) => y)'],
        {
            constant: [
                'const x = 1',
                'const extracted = x + 1',
                ';[extracted].map((y) => y)',
            ],
            function: [
                'const x = 1',
                'function extractedFn() {',
                '  return x + 1',
                '}',
                ';[extractedFn()].map((y) => y)',
            ],
        },
    ],
]);

extracts('The text around a value', [
    [
        'a word right before it',
        'function f() { return«[1]» }',
        {
            constant: [
                'function f() {',
                '  const extracted = [1]',
                '  return extracted',
                '}',
            ],
            function: [
                'function f() {',
                '  function extractedFn() {',
                '    return [1]',
                '  }',
                '  return extractedFn()',
                '}',
            ],
        },
    ],
    [
        'the parentheses of two values',
        'const a = «(1, 2)»',
        {
            constant: ['const extracted = (1, 2)', 'const a = extracted'],
            function: [
                'function extractedFn() {',
                '  return (1, 2)',
                '}',
                'const a = extractedFn()',
            ],
        },
    ],
]);
