import { extracts } from './extractHarness';
import { startClient } from './sharedClient';

startClient();

extracts('What a function would change is not offered as one', [
    [
        'this',
        [
            'class A {',
            '  v = 1',
            '  m() {',
            '    return «this.v + 1»',
            '  }',
            '}',
        ],
        {
            constant: [
                'class A {',
                '  v = 1',
                '  m() {',
                '    const extracted = this.v + 1',
                '    return extracted',
                '  }',
                '}',
            ],
        },
    ],
    [
        'super',
        [
            'const o = {',
            '  f() {',
            '    return «super.toString()»',
            '  },',
            '}',
        ],
        {
            constant: [
                'const o = {',
                '  f() {',
                '    const extracted = super.toString()',
                '    return extracted',
                '  },',
                '}',
            ],
        },
    ],
    [
        'arguments',
        ['function f() {', '  return «arguments.length + 1»', '}'],
        {
            constant: [
                'function f() {',
                '  const extracted = arguments.length + 1',
                '  return extracted',
                '}',
            ],
        },
    ],
    [
        'new.target',
        ['function f() {', '  return «[new.target]»', '}'],
        {
            constant: [
                'function f() {',
                '  const extracted = [new.target]',
                '  return extracted',
                '}',
            ],
        },
    ],
    [
        'a name read outside that it binds',
        ['const f = () => {', '  $saw(«$sine(b := 3)», { fm: b })', '}'],
        {
            constant: [
                'const f = () => {',
                '  const extracted = $sine(b := 3)',
                '  $saw(extracted, { fm: b })',
                '}',
            ],
        },
    ],
    [
        'a parameter that changes around it',
        'const h = (x: number) => [(x = 2), «() => x»]',
        {},
    ],
    [
        'a parameter that a call changes',
        'const f = (x: number, inc = () => x++) => «inc() + x»',
        {
            constant: [
                'const f = (x: number, inc = () => x++) => {',
                '  const extracted = inc() + x',
                '  return extracted',
                '}',
            ],
        },
    ],
    [
        'a parameter that is not set yet',
        'const f = (a = «b + 1», b = 2) => a',
        {},
    ],
    [
        "the call of a class's parent",
        [
            'class A {}',
            'class B extends A {',
            '  constructor() {',
            '    «super()»',
            '  }',
            '}',
        ],
        {},
    ],
    [
        'a name narrowed where it is, in a patch that has the error of the wide one',
        [
            'let v = 1 as number | string',
            'console.log(v.trim())',
            "if (typeof v === 'string') console.log(«v.trim() + 1»)",
        ],
        {
            constant: [
                'let v = 1 as number | string',
                'console.log(v.trim())',
                "if (typeof v === 'string') {",
                '  const extracted = v.trim() + 1',
                '  console.log(extracted)',
                '}',
            ],
        },
    ],
]);

extracts('A class that the code reads', [
    [
        'in its own field',
        ['class Me {', '  static x = 1', '  static y = «Me.x + 1»', '}'],
        {},
    ],
    [
        'a class whose field reads it in a function',
        [
            'class Me {',
            '  static x = 1',
            '  static y = [1].map(() => «Me.x + 1»)[0]',
            '}',
        ],
        {
            constant: [
                'class Me {',
                '  static x = 1',
                '  static y = [1].map(() => {',
                '    const extracted = Me.x + 1',
                '    return extracted',
                '  })[0]',
                '}',
            ],
        },
    ],
    [
        'a method that reads its class',
        [
            'class Me {',
            '  static x = 1',
            '  m() {',
            '    return «Me.x + 1»',
            '  }',
            '}',
        ],
        {
            constant: [
                'class Me {',
                '  static x = 1',
                '  m() {',
                '    const extracted = Me.x + 1',
                '    return extracted',
                '  }',
                '}',
            ],
            function: [
                'class Me {',
                '  static x = 1',
                '  m() {',
                '    function extractedFn() {',
                '      return Me.x + 1',
                '    }',
                '    return extractedFn()',
                '  }',
                '}',
            ],
        },
    ],
]);

extracts('Changes to names it can see', [
    [
        'a top-level name',
        ['let n = 2', 'const o = «[n++].concat(1)»'],
        {
            constant: [
                'let n = 2',
                'const extracted = [n++].concat(1)',
                'const o = extracted',
            ],
            function: [
                'let n = 2',
                'function extractedFn() {',
                '  return [n++].concat(1)',
                '}',
                'const o = extractedFn()',
            ],
        },
    ],
    [
        'a name of the function it is in',
        [
            'function f() {',
            '  let n = 1',
            '  const o = «n++» + 1',
            '  return o + n',
            '}',
        ],
        {
            constant: [
                'function f() {',
                '  let n = 1',
                '  const extracted = n++',
                '  const o = extracted + 1',
                '  return o + n',
                '}',
            ],
            function: [
                'function f() {',
                '  let n = 1',
                '  function extractedFn() {',
                '    return n++',
                '  }',
                '  const o = extractedFn() + 1',
                '  return o + n',
                '}',
            ],
        },
    ],
]);
