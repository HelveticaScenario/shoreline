import { extracts } from './extractHarness';
import { startClient } from './sharedClient';

startClient();

extracts('Types are not parameters', [
    [
        'a type parameter',
        'const f = <T,>(x: T) => «[x as T]»',
        {
            constant: [
                'const f = <T,>(x: T) => {',
                '  const extracted = [x as T]',
                '  return extracted',
                '}',
            ],
            function: [
                'const extractedFn = <T,>(x: T) => [x as T]',
                'const f = <T,>(x: T) => extractedFn<T>(x)',
            ],
        },
    ],
    [
        'a limited type parameter',
        "const q = <K extends string>(a: K) => «[a, 'x']»",
        {
            constant: [
                'const q = <K extends string>(a: K) => {',
                "  const extracted = [a, 'x']",
                '  return extracted',
                '}',
            ],
            function: [
                "const extractedFn = <K extends string>(a: K) => [a, 'x']",
                'const q = <K extends string>(a: K) => extractedFn<K>(a)',
            ],
        },
    ],
    [
        'a type parameter limited by another',
        'const f = <T, U extends T[]>(x: U) => «[x as U]»',
        {
            constant: [
                'const f = <T, U extends T[]>(x: U) => {',
                '  const extracted = [x as U]',
                '  return extracted',
                '}',
            ],
            function: [
                'const extractedFn = <T, U extends T[]>(x: U) => [x as U]',
                'const f = <T, U extends T[]>(x: U) => extractedFn<T, U>(x)',
            ],
        },
    ],
    [
        'a type parameter it can see',
        ['function f<T>(x: T) {', '  return «[x as T]»', '}'],
        {
            constant: [
                'function f<T>(x: T) {',
                '  const extracted = [x as T]',
                '  return extracted',
                '}',
            ],
            function: [
                'function f<T>(x: T) {',
                '  function extractedFn() {',
                '    return [x as T]',
                '  }',
                '  return extractedFn()',
                '}',
            ],
        },
    ],
    [
        'a declared type',
        ['type A = number', 'const f = (x: unknown) => «[x as A]»'],
        {
            constant: [
                'type A = number',
                'const f = (x: unknown) => {',
                '  const extracted = [x as A]',
                '  return extracted',
                '}',
            ],
            function: [
                'type A = number',
                'const extractedFn = (x: unknown) => [x as A]',
                'const f = (x: unknown) => extractedFn(x)',
            ],
        },
    ],
]);

extracts('Types hold', [
    [
        'a literal',
        "kick: $noise(«'pink'»)",
        {
            constant: ["const extracted = 'pink'", 'kick: $noise(extracted)'],
            function: [
                "const extractedFn = (): 'pink' => 'pink'",
                'kick: $noise(extractedFn())',
            ],
        },
    ],
    [
        'a tuple',
        'const t: [number, number] = «[1, 2]»',
        {
            constant: [
                'const extracted: [number, number] = [1, 2]',
                'const t: [number, number] = extracted',
            ],
            function: [
                'const extractedFn = (): [number, number] => [1, 2]',
                'const t: [number, number] = extractedFn()',
            ],
        },
    ],
    [
        'a narrowed name',
        [
            'const s = (n: string | null) => {',
            '  if (n !== null) {',
            '    return [1].map(() => «n.length + 1»)',
            '  }',
            '}',
        ],
        {
            constant: [
                'const s = (n: string | null) => {',
                '  if (n !== null) {',
                '    return [1].map(() => {',
                '      const extracted = n.length + 1',
                '      return extracted',
                '    })',
                '  }',
                '}',
            ],
            function: [
                'const s = (n: string | null) => {',
                '  if (n !== null) {',
                '    function extractedFn() {',
                '      return n.length + 1',
                '    }',
                '    return [1].map(() => extractedFn())',
                '  }',
                '}',
            ],
        },
    ],
]);

extracts("A callback's parameters keep their types", [
    [
        'a name',
        ['const voices = [1, 2]', 'kick: $mix(voices.map(«(v) => $saw(v)»))'],
        {
            constant: [
                'const voices = [1, 2]',
                'const extracted = (v: number) => $saw(v)',
                'kick: $mix(voices.map(extracted))',
            ],
            function: [
                'const voices = [1, 2]',
                'const extractedFn = () => (v: number) => $saw(v)',
                'kick: $mix(voices.map(extractedFn()))',
            ],
        },
    ],
    [
        'an object taken apart',
        ['const xs = [{ a: 1 }]', 'const r = xs.map(«({ a }) => $saw(a)»)'],
        {
            constant: [
                'const xs = [{ a: 1 }]',
                'const extracted = ({ a }: { a: number }) => $saw(a)',
                'const r = xs.map(extracted)',
            ],
            function: [
                'const xs = [{ a: 1 }]',
                'const extractedFn =',
                '  () =>',
                '  ({ a }: { a: number }) =>',
                '    $saw(a)',
                'const r = xs.map(extractedFn())',
            ],
        },
    ],
    [
        'a list taken apart, with a default',
        [
            'const xs = [[1, 2]]',
            'const r = xs.map(«([a] = [3], i = 4) => a + i»)',
        ],
        {
            constant: [
                'const xs = [[1, 2]]',
                'const extracted = ([a]: number[] = [3], i: number = 4) =>',
                '  a + i',
                'const r = xs.map(extracted)',
            ],
            function: [
                'const xs = [[1, 2]]',
                'const extractedFn =',
                '  () =>',
                '  ([a]: number[] = [3], i: number = 4) =>',
                '    a + i',
                'const r = xs.map(extractedFn())',
            ],
        },
    ],
    [
        'the rest',
        ['const xs = [1]', 'const r = xs.map(«(...all) => all.length»)'],
        {
            constant: [
                'const xs = [1]',
                'const extracted = (',
                '  ...all: [value: number, index: number, array: number[]]',
                ') => all.length',
                'const r = xs.map(extracted)',
            ],
            function: [
                'const xs = [1]',
                'const extractedFn =',
                '  () =>',
                '  (',
                '    ...all: [value: number, index: number, array: number[]]',
                '  ) =>',
                '    all.length',
                'const r = xs.map(extractedFn())',
            ],
        },
    ],
    [
        'in a list',
        'const fs: ((x: number) => number)[] = «[(x) => x]»',
        {
            constant: [
                'const extracted = [(x: number) => x]',
                'const fs: ((x: number) => number)[] = extracted',
            ],
            function: [
                'const extractedFn = () => [(x: number) => x]',
                'const fs: ((x: number) => number)[] = extractedFn()',
            ],
        },
    ],
    [
        'in a choice',
        ['const c = true', 'const r = [1].map(«c ? (x) => x : (x) => 2»)'],
        {
            constant: [
                'const c = true',
                'const extracted = c ? (x: number) => x : (x: number) => 2',
                'const r = [1].map(extracted)',
            ],
            function: [
                'const c = true',
                'const extractedFn = () =>',
                '  c ? (x: number) => x : (x: number) => 2',
                'const r = [1].map(extractedFn())',
            ],
        },
    ],
]);

/** A type too long for the checker to write in full unless it is asked to. */
const LONG_TYPE = Array.from({ length: 40 }, (_, i) => `'m${i + 10}'`);

extracts('A long type', [
    [
        'is written in full',
        [
            `const xs = [${LONG_TYPE.join(', ')}] as const`,
            'const ys = xs.map((v) => «[v]»)',
        ],
        {
            constant: [
                `const xs = [${LONG_TYPE.join(', ')}] as const`,
                'const ys = xs.map((v) => {',
                '  const extracted = [v]',
                '  return extracted',
                '})',
            ],
            function: [
                `const xs = [${LONG_TYPE.join(', ')}] as const`,
                'const extractedFn = (',
                '  v:',
                `${LONG_TYPE.map((member) => `    | ${member}`).join('\n')},`,
                ') => [v]',
                'const ys = xs.map((v) => extractedFn(v))',
            ],
        },
    ],
]);
