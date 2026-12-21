import { extracts, offersNoExtract } from './extractHarness';
import { startClient } from './sharedClient';

startClient();

extracts('The expression a selection covers', [
    [
        'inside parentheses',
        'const a = («2 + 3») * 4',
        {
            constant: ['const extracted = 2 + 3', 'const a = extracted * 4'],
            function: [
                'function extractedFn() {',
                '  return 2 + 3',
                '}',
                'const a = extractedFn() * 4',
            ],
        },
    ],
    [
        'with its parentheses',
        'const a = «(2 + 3)» * 4',
        {
            constant: ['const extracted = 2 + 3', 'const a = extracted * 4'],
            function: [
                'function extractedFn() {',
                '  return 2 + 3',
                '}',
                'const a = extractedFn() * 4',
            ],
        },
    ],
    [
        'with spaces around it',
        'kick: $saw(« 1 + 2 »)',
        {
            constant: ['const extracted = 1 + 2', 'kick: $saw(extracted)'],
            function: [
                'function extractedFn() {',
                '  return 1 + 2',
                '}',
                'kick: $saw(extractedFn())',
            ],
        },
    ],
    [
        'a minus and its value',
        ['const x: number = 1', 'const y = «-x»'],
        {
            constant: [
                'const x: number = 1',
                'const extracted = -x',
                'const y = extracted',
            ],
            function: [
                'const x: number = 1',
                'function extractedFn() {',
                '  return -x',
                '}',
                'const y = extractedFn()',
            ],
        },
    ],
    [
        'a value under a minus',
        ['const x: number = 1', 'const y = -«x.toFixed(1)»'],
        {
            constant: [
                'const x: number = 1',
                'const extracted = x.toFixed(1)',
                'const y = -extracted',
            ],
            function: [
                'const x: number = 1',
                'function extractedFn() {',
                '  return x.toFixed(1)',
                '}',
                'const y = -extractedFn()',
            ],
        },
    ],
    [
        'a whole statement',
        '«$setTempo(120);»',
        {
            constant: 'const extracted = $setTempo(120)',
            function: [
                'function extractedFn() {',
                '  return $setTempo(120)',
                '}',
                'extractedFn()',
            ],
        },
    ],
    [
        'a whole declaration',
        ['«const a = 1 + 2»', 'kick: $saw(a)'],
        {
            constant: [
                'const extracted = 1 + 2',
                'const a = extracted',
                'kick: $saw(a)',
            ],
            function: [
                'function extractedFn() {',
                '  return 1 + 2',
                '}',
                'const a = extractedFn()',
                'kick: $saw(a)',
            ],
        },
    ],
    [
        'an optional chain',
        ['const o: any = {}', 'const z = «o?.a?.b»'],
        {
            constant: [
                'const o: any = {}',
                'const extracted = o?.a?.b',
                'const z = extracted',
            ],
            function: [
                'const o: any = {}',
                'function extractedFn() {',
                '  return o?.a?.b',
                '}',
                'const z = extractedFn()',
            ],
        },
    ],
    [
        'a comment in the parentheses with it',
        'kick: $saw((/* pitch */ «1 + 1»))',
        {
            constant: [
                'const extracted = /* pitch */ 1 + 1',
                'kick: $saw(extracted)',
            ],
            function: [
                'function extractedFn() {',
                '  return /* pitch */ 1 + 1',
                '}',
                'kick: $saw(extractedFn())',
            ],
        },
    ],
    [
        'past a binding and a label',
        ['$sine(a := 1)', "bass: $saw('c2').lpf(«800»)"],
        {
            constant: [
                '$sine(a := 1)',
                'const extracted = 800',
                "bass: $saw('c2').lpf(extracted)",
            ],
            function: [
                '$sine(a := 1)',
                'function extractedFn() {',
                '  return 800',
                '}',
                "bass: $saw('c2').lpf(extractedFn())",
            ],
        },
    ],
]);

offersNoExtract('No extract', [
    ['part of a pattern', 'kick: $saw($`c «e» g`)'],
    ['part of a sum', 'const a = 1 + «2 + 3»'],
    ['an uneven part of a product', 'const a = «2 + 3» * 4'],
    ['part of an optional chain', ['const o: any = {}', 'const z = «o?.a»?.b']],
    ['a callee', 'kick: «$saw(1).lpf»(800)'],
    ['an assignment target', ['const o = { a: 1 }', '«o.a» = 3']],
    ['an updated property', ['const o = { a: 1 }', '«o.a»++']],
    ['a deleted property', ['const o: any = { a: 1 }', 'delete «o.a»']],
    ['a destructuring target', ['const o = { a: 1 }', ';[«o.a»] = [2]']],
    ['a loop target', ['const o = { a: 1 }', 'for («o.a» of [1]) {}']],
    ['a property name', "const o = { «'a-b'»: 1 }"],
    ['a declared name', 'const «a» = 1'],
    ['a type', "const f = (x: «'a'») => x"],
    ['a directive', ["'use ¦strict'", 'kick: $saw(1)']],
    ['part of a regular expression', 'const a = /«x»/'],
    ["an enum member's value", 'enum E { A = «1 + 1» }'],
    ['a blank line', ['kick: $saw(1)', '¦', '']],
    ['a track', '«kick: $saw(1)»'],
    ['a name', ['const x = [1]', '«x».map((y) => y)']],
]);

offersNoExtract('Control arguments stay literal', [
    ['a label', "kick: $saw($slider(«'cut'», 1, 0, 5))"],
    ['a value', "kick: $saw($slider('cut', «1», 0, 5))"],
    ['a button label', "kick: $saw($btn(«'go'»))"],
    ['a group label', "kick: $saw($slider('cut', 1, 0, 5, $cGroup(«'tone'»)))"],
]);

extracts('Controls', [
    [
        'a cursor in a control argument takes the control',
        ["const g = $cGroup('G')", "kick: $saw($slider('c¦ut', 1, 0, 5, g))"],
        {
            constant: [
                "const g = $cGroup('G')",
                "const extracted = $slider('cut', 1, 0, 5, g)",
                'kick: $saw(extracted)',
            ],
            function: [
                "const g = $cGroup('G')",
                'function extractedFn() {',
                "  return $slider('cut', 1, 0, 5, g)",
                '}',
                'kick: $saw(extractedFn())',
            ],
        },
    ],
    [
        'a control group is a constant',
        "kick: $saw($slider('cut', 1, 0, 5, «$cGroup('tone')»))",
        {
            constant: [
                "const extracted = $cGroup('tone')",
                "kick: $saw($slider('cut', 1, 0, 5, extracted))",
            ],
        },
    ],
]);
