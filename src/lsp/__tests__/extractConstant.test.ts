import { extracts } from './extractHarness';
import { startClient } from './sharedClient';

startClient();

extracts('A constant stays where its names are', [
    [
        'in an arrow that returns an object',
        'const f = (v: number) => ({ a: «v + 1» })',
        {
            constant: [
                'const f = (v: number) => {',
                '  const extracted = v + 1',
                '  return { a: extracted }',
                '}',
            ],
            function: [
                'function extractedFn(v: number) {',
                '  return v + 1',
                '}',
                'const f = (v: number) => ({ a: extractedFn(v) })',
            ],
        },
    ],
    [
        'above a switch',
        [
            'const f = (a: number) => {',
            '  switch («a * 2») {',
            '    default:',
            '      return 1',
            '  }',
            '}',
        ],
        {
            constant: [
                'const f = (a: number) => {',
                '  const extracted = a * 2',
                '  switch (extracted) {',
                '    default:',
                '      return 1',
                '  }',
                '}',
            ],
            function: [
                'const f = (a: number) => {',
                '  function extractedFn() {',
                '    return a * 2',
                '  }',
                '  switch (extractedFn()) {',
                '    default:',
                '      return 1',
                '  }',
                '}',
            ],
        },
    ],
    [
        'above a case',
        [
            'const n: number = 2',
            'switch (n) {',
            '  case «1 + 1»:',
            '    $setTempo(100)',
            '}',
        ],
        {
            constant: [
                'const n: number = 2',
                'const extracted = 1 + 1',
                'switch (n) {',
                '  case extracted:',
                '    $setTempo(100)',
                '}',
            ],
            function: [
                'const n: number = 2',
                'function extractedFn() {',
                '  return 1 + 1',
                '}',
                'switch (n) {',
                '  case extractedFn():',
                '    $setTempo(100)',
                '}',
            ],
        },
    ],
    [
        'above a class in its function',
        [
            'function f(a: number) {',
            '  class A {',
            '    v = «a * 2»',
            '  }',
            '  return new A()',
            '}',
        ],
        {
            constant: [
                'function f(a: number) {',
                '  const extracted = a * 2',
                '  class A {',
                '    v = extracted',
                '  }',
                '  return new A()',
                '}',
            ],
            function: [
                'function f(a: number) {',
                '  function extractedFn() {',
                '    return a * 2',
                '  }',
                '  class A {',
                '    v = extractedFn()',
                '  }',
                '  return new A()',
                '}',
            ],
        },
    ],
    [
        'above a class when it is the same for each instance',
        ['class A {', '  v = «1 + 1»', '}'],
        {
            constant: [
                'const extracted = 1 + 1',
                'class A {',
                '  v = extracted',
                '}',
            ],
            function: [
                'function extractedFn() {',
                '  return 1 + 1',
                '}',
                'class A {',
                '  v = extractedFn()',
                '}',
            ],
        },
    ],
    [
        'not outside a class when each instance has its own',
        ['class A {', '  v = «[1]»', '}'],
        {
            function: [
                'function extractedFn() {',
                '  return [1]',
                '}',
                'class A {',
                '  v = extractedFn()',
                '}',
            ],
        },
    ],
    [
        "in a loop's body",
        'for (let i = 0; i < 2; i++) $setTempo(«i + 1»)',
        {
            constant: [
                'for (let i = 0; i < 2; i++) {',
                '  const extracted = i + 1',
                '  $setTempo(extracted)',
                '}',
            ],
            function: [
                'function extractedFn(i: number) {',
                '  return i + 1',
                '}',
                'for (let i = 0; i < 2; i++) $setTempo(extractedFn(i))',
            ],
        },
    ],
    [
        'in a catch',
        [
            'try {',
            '  $setTempo(1)',
            '} catch (e) {',
            '  $setTempo(«e.x + 1»)',
            '}',
        ],
        {
            constant: [
                'try {',
                '  $setTempo(1)',
                '} catch (e) {',
                '  const extracted = e.x + 1',
                '  $setTempo(extracted)',
                '}',
            ],
            function: [
                'try {',
                '  $setTempo(1)',
                '} catch (e) {',
                '  function extractedFn() {',
                '    return e.x + 1',
                '  }',
                '  $setTempo(extractedFn())',
                '}',
            ],
        },
    ],
    [
        'not above a name of its own declaration',
        ['const a = 1,', '  b = «a + 1»'],
        {
            function: [
                'function extractedFn() {',
                '  return a + 1',
                '}',
                'const a = 1,',
                '  b = extractedFn()',
            ],
        },
    ],
]);

extracts('Braces go around a lone statement', [
    [
        'an if',
        'if (true) $setTempo(«60 + 60»)',
        {
            constant: [
                'if (true) {',
                '  const extracted = 60 + 60',
                '  $setTempo(extracted)',
                '}',
            ],
            function: [
                'function extractedFn() {',
                '  return 60 + 60',
                '}',
                'if (true) $setTempo(extractedFn())',
            ],
        },
    ],
    [
        'an else if',
        ['let a = 1', 'if (a) {', '  a = 2', '} else if («a + 1») a = 3'],
        {
            constant: [
                'let a = 1',
                'if (a) {',
                '  a = 2',
                '} else {',
                '  const extracted = a + 1',
                '  if (extracted) a = 3',
                '}',
            ],
            function: [
                'let a = 1',
                'function extractedFn() {',
                '  return a + 1',
                '}',
                'if (a) {',
                '  a = 2',
                '} else if (extractedFn()) a = 3',
            ],
        },
    ],
    [
        'a do',
        ['do $setTempo(«1 + 2»)', 'while (false)'],
        {
            constant: [
                'do {',
                '  const extracted = 1 + 2',
                '  $setTempo(extracted)',
                '} while (false)',
            ],
            function: [
                'function extractedFn() {',
                '  return 1 + 2',
                '}',
                'do $setTempo(extractedFn())',
                'while (false)',
            ],
        },
    ],
]);
