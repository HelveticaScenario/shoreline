import { extracts } from './extractHarness';
import { startClient } from './sharedClient';

startClient();

extracts('A constant is worked out when it was before', [
    [
        "not a loop's test",
        ['let q = 3', 'while («q > 0») q--'],
        {
            function: [
                'let q = 3',
                'function extractedFn() {',
                '  return q > 0',
                '}',
                'while (extractedFn()) q--',
            ],
        },
    ],
    [
        "not a loop's step",
        ['const k = 1', 'for (let i = 0; i < 3; i += «k + i») {}'],
        {
            function: [
                'const k = 1',
                'function extractedFn(i: number) {',
                '  return k + i',
                '}',
                'for (let i = 0; i < 3; i += extractedFn(i)) {}',
            ],
        },
    ],
    [
        'not the guarded part of an and',
        ['const q: any = null', 'const z = q && «q.foo.bar»'],
        {
            function: [
                'const q: any = null',
                'function extractedFn() {',
                '  return q.foo.bar',
                '}',
                'const z = q && extractedFn()',
            ],
        },
    ],
    [
        'not a guarded part of a choice',
        ['const q: any = null', 'kick: $saw(q ? «q.foo» : 1)'],
        {
            function: [
                'const q: any = null',
                'function extractedFn() {',
                '  return q.foo',
                '}',
                'kick: $saw(q ? extractedFn() : 1)',
            ],
        },
    ],
    [
        'not a guarded number that may be an object',
        'const f = (x: number | { valueOf(): number }, c: boolean) => (c ? «+x» : 0)',
        {
            function: [
                'function extractedFn(x: number | { valueOf(): number }) {',
                '  return +x',
                '}',
                'const f = (',
                '  x: number | { valueOf(): number },',
                '  c: boolean,',
                ') => (c ? extractedFn(x) : 0)',
            ],
        },
    ],
    [
        'a guarded number',
        'const f = (x: number, c: boolean) => (c ? «+x» : 0)',
        {
            constant: [
                'const f = (x: number, c: boolean) => {',
                '  const extracted = +x',
                '  return c ? extracted : 0',
                '}',
            ],
            function: [
                'function extractedFn(x: number) {',
                '  return +x',
                '}',
                'const f = (x: number, c: boolean) =>',
                '  c ? extractedFn(x) : 0',
            ],
        },
    ],
    [
        'not a part that makes a module in a branch',
        ['const c = true', 'kick: c ? «$saw(1)» : $sine(2)'],
        {
            function: [
                'const c = true',
                'function extractedFn() {',
                '  return $saw(1)',
                '}',
                'kick: c ? extractedFn() : $sine(2)',
            ],
        },
    ],
    [
        'a part of a branch that does nothing by itself',
        ['const c = true', 'kick: c ? $saw(«220 * 2») : $sine(2)'],
        {
            constant: [
                'const c = true',
                'const extracted = 220 * 2',
                'kick: c ? $saw(extracted) : $sine(2)',
            ],
            function: [
                'const c = true',
                'function extractedFn() {',
                '  return 220 * 2',
                '}',
                'kick: c ? $saw(extractedFn()) : $sine(2)',
            ],
        },
    ],
    [
        'not past a call that may change it',
        [
            'let i = 0',
            'const next = () => i++',
            'console.log(next(), «next() + 1»)',
        ],
        {
            function: [
                'let i = 0',
                'const next = () => i++',
                'function extractedFn() {',
                '  return next() + 1',
                '}',
                'console.log(next(), extractedFn())',
            ],
        },
    ],
    [
        'not past a set that it reads',
        ['let i = 0', 'console.log((i = 2), «i + 1»)'],
        {
            function: [
                'let i = 0',
                'function extractedFn() {',
                '  return i + 1',
                '}',
                'console.log((i = 2), extractedFn())',
            ],
        },
    ],
    [
        'with its update first',
        ['let x = 1', 'const y = «x++» + 1'],
        {
            constant: [
                'let x = 1',
                'const extracted = x++',
                'const y = extracted + 1',
            ],
            function: [
                'let x = 1',
                'function extractedFn() {',
                '  return x++',
                '}',
                'const y = extractedFn() + 1',
            ],
        },
    ],
    [
        "an optional call's argument that does nothing by itself",
        ['const o: any = {}', 'const z = o?.a(«1 + 1»)'],
        {
            constant: [
                'const o: any = {}',
                'const extracted = 1 + 1',
                'const z = o?.a(extracted)',
            ],
            function: [
                'const o: any = {}',
                'function extractedFn() {',
                '  return 1 + 1',
                '}',
                'const z = o?.a(extractedFn())',
            ],
        },
    ],
    [
        "not an optional call's argument that may throw",
        ['const o: any = {}', 'const z = o?.a(«o.b»)'],
        {
            function: [
                'const o: any = {}',
                'function extractedFn() {',
                '  return o.b',
                '}',
                'const z = o?.a(extractedFn())',
            ],
        },
    ],
    [
        'not its own declaration',
        'const fb: any = $saw(«() => fb»)',
        {
            function: [
                'function extractedFn() {',
                '  return () => fb',
                '}',
                'const fb: any = $saw(extractedFn())',
            ],
        },
    ],
    [
        'an await',
        [
            'async function f(p: Promise<number>) {',
            '  return «await p» + 1',
            '}',
        ],
        {
            constant: [
                'async function f(p: Promise<number>) {',
                '  const extracted = await p',
                '  return extracted + 1',
                '}',
            ],
        },
    ],
    [
        'the first of a generator',
        [
            'function* g(): Generator<number, void, number> {',
            '  $setTempo(«yield 1»)',
            '}',
        ],
        {
            constant: [
                'function* g(): Generator<number, void, number> {',
                '  const extracted = yield 1',
                '  $setTempo(extracted)',
                '}',
            ],
        },
    ],
]);

extracts('A name nothing else has', [
    [
        'taken around it',
        [
            'const extracted = 1',
            'function g() {',
            '  return extracted + «220»',
            '}',
        ],
        {
            constant: [
                'const extracted = 1',
                'function g() {',
                '  const extracted1 = 220',
                '  return extracted + extracted1',
                '}',
            ],
            function: [
                'const extracted = 1',
                'function g() {',
                '  function extractedFn() {',
                '    return 220',
                '  }',
                '  return extracted + extractedFn()',
                '}',
            ],
        },
    ],
    [
        'taken by a parameter',
        'const f = (extracted: number) => extracted + «2 * 3»',
        {
            constant: [
                'const f = (extracted: number) => {',
                '  const extracted1 = 2 * 3',
                '  return extracted + extracted1',
                '}',
            ],
            function: [
                'function extractedFn() {',
                '  return 2 * 3',
                '}',
                'const f = (extracted: number) => extracted + extractedFn()',
            ],
        },
    ],
    [
        'taken elsewhere',
        [
            'function g() {',
            '  const extracted = 5',
            '  return extracted',
            '}',
            'kick: $saw(«1 + 2»)',
        ],
        {
            constant: [
                'function g() {',
                '  const extracted = 5',
                '  return extracted',
                '}',
                'const extracted1 = 1 + 2',
                'kick: $saw(extracted1)',
            ],
            function: [
                'function g() {',
                '  const extracted = 5',
                '  return extracted',
                '}',
                'function extractedFn() {',
                '  return 1 + 2',
                '}',
                'kick: $saw(extractedFn())',
            ],
        },
    ],
    [
        'only the start of a name taken',
        ['const extractedBass = 1', 'kick: $saw(«1 + 2»)'],
        {
            constant: [
                'const extractedBass = 1',
                'const extracted = 1 + 2',
                'kick: $saw(extracted)',
            ],
            function: [
                'const extractedBass = 1',
                'function extractedFn() {',
                '  return 1 + 2',
                '}',
                'kick: $saw(extractedFn())',
            ],
        },
    ],
    [
        'in a comment',
        ['// const extracted is nice', 'kick: $saw(«1 + 2»)'],
        {
            constant: [
                '// const extracted is nice',
                'const extracted = 1 + 2',
                'kick: $saw(extracted)',
            ],
            function: [
                '// const extracted is nice',
                'function extractedFn() {',
                '  return 1 + 2',
                '}',
                'kick: $saw(extractedFn())',
            ],
        },
    ],
    [
        'like a misspelt name',
        ['kick: $saw(extractes)', 'lead: $saw(«1 + 2»)'],
        {
            constant: [
                'kick: $saw(extractes)',
                'const extracted = 1 + 2',
                'lead: $saw(extracted)',
            ],
            function: [
                'kick: $saw(extractes)',
                'function extractedFn() {',
                '  return 1 + 2',
                '}',
                'lead: $saw(extractedFn())',
            ],
        },
    ],
]);

extracts('No constant past a call that sets what the patch has one of', [
    [
        'the main gain',
        'const result = [$setMainGain(2), «$setMainGain(1)»]',
        {
            function: [
                'function extractedFn() {',
                '  return $setMainGain(1)',
                '}',
                'const result = [$setMainGain(2), extractedFn()]',
            ],
        },
    ],
    [
        'the main opacity of the video',
        'const result = [$v.setMainOpacity(1), «$v.setMainOpacity(0)»]',
        {
            function: [
                'function extractedFn() {',
                '  return $v.setMainOpacity(0)',
                '}',
                'const result = [$v.setMainOpacity(1), extractedFn()]',
            ],
        },
    ],
    [
        'the main opacity, set through a name',
        [
            'const v = $v',
            'const result = [v.setMainOpacity(1), «v.setMainOpacity(0)»]',
        ],
        {
            function: [
                'const v = $v',
                'function extractedFn() {',
                '  return v.setMainOpacity(0)',
                '}',
                'const result = [v.setMainOpacity(1), extractedFn()]',
            ],
        },
    ],
    [
        'the main function of the video',
        [
            'const f = (mix: VideoSignal) => mix.hue(0.5)',
            'const result = [$v.setMainOpacity(1), «$v.setEndOfChainCb(f)»]',
        ],
        {
            function: [
                'const f = (mix: VideoSignal) => mix.hue(0.5)',
                'function extractedFn() {',
                '  return $v.setEndOfChainCb(f)',
                '}',
                'const result = [$v.setMainOpacity(1), extractedFn()]',
            ],
        },
    ],
]);
