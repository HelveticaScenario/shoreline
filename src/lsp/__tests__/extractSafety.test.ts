import { extracts, offersNoConstant } from './extractHarness';
import { startClient } from './sharedClient';

startClient();

offersNoConstant('No constant past code that changes a list', [
    [
        'a list that is mapped',
        [
            'const a = [0, 3].map((v) => v + 1)',
            'const result = [a.shift(), «a[0] * 2»]',
        ],
    ],
    [
        'its length',
        ['const a = [1].slice()', 'const result = a.push(2) * «a.length»'],
    ],
    [
        'a text that is split',
        ["const a = 'a b c'.split(' ')", 'const result = [a.pop(), «a.pop()»]'],
    ],
    [
        'an item that is set',
        [
            'const a = [3, 4].concat(5)',
            'const result = [(a[0] = 9), «a[0] + 1»]',
        ],
    ],
    [
        'an item taken out of a list',
        ['const a = [{ v: 0 }][0]', 'const result = [(a.v = 3), «a.v + 1»]'],
    ],
    [
        'a list with a type',
        [
            'const a = [0, 1] as number[]',
            'const result = [(a[0] = 3), «a[0] + 1»]',
        ],
    ],
    [
        'a list a function changes',
        [
            'const bump = (a: number[]) => a.push(9)',
            'const a = [1, 2].filter((v) => v)',
            'const result = [bump(a), «a.length * 1»]',
        ],
    ],
    [
        'a list that is joined to another',
        ['const a = [1]', 'const result = [a.push(3), «[1].concat(a)»]'],
    ],
    [
        'a list that is spread',
        ['const a = [1]', 'const result = [a.push(3), «[...a]»]'],
    ],
    [
        'a list in a text',
        ['const a = [1]', 'const result = [a.push(3), «`${a}`»]'],
    ],
    [
        'a member that a function takes apart',
        [
            'const o = { v: 1 }',
            'const f = () => {',
            '  const { v } = o',
            '  return v',
            '}',
            'const result = [(o.v = 2), «f() + 1»]',
        ],
    ],
    [
        'what a pattern takes apart',
        [
            'let c = 0',
            'const { [«`a${c}`»]: result } = (c++, { a1: 1 } as any)',
        ],
    ],
]);

offersNoConstant('No constant past a function that is handed over', [
    [
        'a method',
        [
            'let c = 0',
            'const o = { inc: (x: number) => (c++, x) }',
            'const result = [[1].map(o.inc), «c * 2»]',
        ],
    ],
    [
        'a name with a type',
        [
            'let c = 0',
            'const inc = (x: number) => (c++, x)',
            'const result = [[1].map(inc as (x: number) => number), «c * 2»]',
        ],
    ],
    [
        'one of two names',
        [
            'let c = 0',
            'const inc = (x: number) => (c++, x)',
            'const result = [[1].map(c ? inc : inc), «c + 0»]',
        ],
    ],
    [
        'to sort by',
        [
            'let c = 0',
            'const cmp = { by: () => (c++, 0) }',
            'const result = [[2, 1].sort(cmp.by), «c + 0»]',
        ],
    ],
    [
        'a name that is set again',
        [
            'let c = 0',
            'let f = () => 1',
            'f = () => c++',
            'const result = [f(), «c + 1»]',
        ],
    ],
    [
        'functions that call each other',
        [
            'let k = 0',
            'function f(d: number): number {',
            '  if (d > 0) g(d - 1)',
            '  k++',
            '  return k',
            '}',
            'function g(d: number): number {',
            '  return f(d)',
            '}',
            'const result = [g(0), «f(1)»]',
        ],
    ],
]);

offersNoConstant('No constant past code that runs where no call is written', [
    [
        'a getter',
        [
            'let c = 0',
            'const o = {',
            '  get x() {',
            '    return c++',
            '  },',
            '}',
            'const result = [o.x, «c + 1»]',
        ],
    ],
    [
        'a spread getter',
        [
            'let c = 0',
            'const o = {',
            '  get x() {',
            '    return c++',
            '  },',
            '}',
            'const result = [{ ...o }, «c + 1»]',
        ],
    ],
    [
        'an iterator',
        [
            'let c = 0',
            'const o: any = {',
            '  *[Symbol.iterator]() {',
            '    c = 5',
            '    yield 1',
            '  },',
            '}',
            'const result = [[...o], «c + 1»]',
        ],
    ],
    [
        'a text',
        [
            'let c = 0',
            "const o = { toString: () => ((c = 2), '') }",
            'const result = [`${o}`, «c + 1»]',
        ],
    ],
]);

offersNoConstant('No constant of guarded code that can throw', [
    ['in', ['const o: any = null', "const result = o && «'a' in o»"]],
    [
        'in, with a type',
        [
            'const o: { a?: number } | null = null as any',
            "const result = o !== null && «'a' in o»",
        ],
    ],
    [
        'in, as an argument',
        ['const o: any = null', "const result = o?.f(«'a' in o») ?? 0"],
    ],
    [
        'instanceof',
        ['const C: any = undefined', 'const result = C ? «1 instanceof C» : 0'],
    ],
    [
        'a product of any value',
        [
            'const x: any = 1n',
            "const result = typeof x === 'number' ? «x * 2» : 0",
        ],
    ],
    [
        'a plus before any value',
        [
            'const x: any = 1n',
            "const result = typeof x === 'number' ? «+x» : 0",
        ],
    ],
    [
        'a text of any value',
        [
            'const x: any = Symbol()',
            "const result = typeof x === 'string' ? «`q${x}`» : 0",
        ],
    ],
    [
        'a constant that is not set yet',
        [
            'let on = false',
            'const play = () => (on ? «rate * 2» : 0)',
            'const result = play()',
            'const rate = 3',
        ],
    ],
    [
        'a constant below a function declared higher',
        [
            'let on = false',
            'const result = f()',
            'const rate = 3',
            'function f() {',
            '  return on && «rate + 1»',
            '}',
        ],
    ],
    [
        'a class that is not made yet',
        [
            'let on = false',
            'const f = () => on && «typeof Later»',
            'const result = f()',
            'class Later {}',
        ],
    ],
]);

extracts('Guarded code that cannot throw', [
    [
        'a number',
        'const f = (x: number) => (x > 0 ? «x * 2» : 0)',
        {
            constant: [
                'const f = (x: number) => {',
                '  const extracted = x * 2',
                '  return x > 0 ? extracted : 0',
                '}',
            ],
            function: [
                'function extractedFn(x: number) {',
                '  return x * 2',
                '}',
                'const f = (x: number) => (x > 0 ? extractedFn(x) : 0)',
            ],
        },
    ],
    [
        'a constant that is set',
        [
            'const rate = 3',
            'let on = false',
            'const f = () => (on ? «rate * 2» : 0)',
        ],
        {
            constant: [
                'const rate = 3',
                'let on = false',
                'const f = () => {',
                '  const extracted = rate * 2',
                '  return on ? extracted : 0',
                '}',
            ],
            function: [
                'const rate = 3',
                'let on = false',
                'function extractedFn() {',
                '  return rate * 2',
                '}',
                'const f = () => (on ? extractedFn() : 0)',
            ],
        },
    ],
]);

extracts('Order', [
    [
        'of settings',
        'const a = [$setTempo(120), «$setTempo(90)»]',
        {
            function: [
                'function extractedFn() {',
                '  return $setTempo(90)',
                '}',
                'const a = [$setTempo(120), extractedFn()]',
            ],
        },
    ],
    [
        'of settings by another name',
        ['const set = $setTempo', 'const a = [set(120), «set(90)»]'],
        {
            function: [
                'const set = $setTempo',
                'function extractedFn() {',
                '  return set(90)',
                '}',
                'const a = [set(120), extractedFn()]',
            ],
        },
    ],
    [
        'of random numbers',
        'const a = [Math.random(), «Math.random() * 2»]',
        {
            function: [
                'function extractedFn() {',
                '  return Math.random() * 2',
                '}',
                'const a = [Math.random(), extractedFn()]',
            ],
        },
    ],
    [
        'of a module that is given a function, and what it changes',
        [
            'let c = 0',
            'const f = (cb: any) => [$super(1, cb), «c + 1»]',
            'f((v: any) => (c++, $saw(v)))',
        ],
        {
            function: [
                'let c = 0',
                'function extractedFn() {',
                '  return c + 1',
                '}',
                'const f = (cb: any) => [$super(1, cb), extractedFn()]',
                'f((v: any) => (c++, $saw(v)))',
            ],
        },
    ],
    [
        'of modules made of any value',
        'const f = (o: any) => [$sine(o.a), «$saw(o.b)»]',
        {
            constant: [
                'const f = (o: any) => {',
                '  const extracted = $saw(o.b)',
                '  return [$sine(o.a), extracted]',
                '}',
            ],
            function: [
                'function extractedFn(o) {',
                '  return $saw(o.b)',
                '}',
                'const f = (o: any) => [$sine(o.a), extractedFn(o)]',
            ],
        },
    ],
    [
        'of reads, which can be any',
        [
            'const notes = [0, 7]',
            'kick: $mix(notes.map((n) => $saw(n))).lpf(«notes.length * 100»)',
        ],
        {
            constant: [
                'const notes = [0, 7]',
                'const extracted = notes.length * 100',
                'kick: $mix(notes.map((n) => $saw(n))).lpf(extracted)',
            ],
            function: [
                'const notes = [0, 7]',
                'function extractedFn() {',
                '  return notes.length * 100',
                '}',
                'kick: $mix(notes.map((n) => $saw(n))).lpf(extractedFn())',
            ],
        },
    ],
]);
