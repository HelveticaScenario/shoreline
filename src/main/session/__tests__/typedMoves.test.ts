import { type Case, checkUpdates } from './typedCases';

const KEYS = `const f = (o) => $saw(o.ka)
a: f({
    ka: 1,
    kb: 2,
    kc: 3,
})`;

const CASES: readonly Case[] = [
    [
        'that someone moves below a changed one',
        "x: $saw('c', {\n    gate: 1,\n    pw: 2,\n    fm: 3,\n})",
        [
            ['bob', 'pw: |2|', '4'],
            ['fred', '    pw: 4,\n||', '    gate: 1,\n'],
            ['fred', '{\n|    gate: 1,\n|', ''],
        ],
        { bob: "x: $saw('c', {\n    gate: 1,\n    pw: 4,\n    fm: 3,\n})" },
    ],
    [
        'that someone moves past a new one, then changed',
        "x: $saw('c2', { pw: 2 })",
        [
            ['bob', 'pw: 2||', ', fm: 1'],
            ['fred', '|pw: 2, |', ''],
            ['fred', 'fm: 1||', ', pw: 2'],
            ['bob', 'pw: |2|', '3'],
        ],
        {
            bob: "x: $saw('c2', { fm: 1, pw: 3 })",
            fred: "x: $saw('c2', { pw: 2 })",
        },
    ],
    [
        'that someone moves past a new one, then deleted',
        "x: $saw('c2', { pw: 2 })",
        [
            ['bob', 'pw: 2||', ', fm: 1'],
            ['fred', '|pw: 2, |', ''],
            ['fred', 'fm: 1||', ', pw: 2'],
            ['bob', '|, pw: 2|', ''],
        ],
        { bob: "x: $saw('c2', { fm: 1 })", fred: "x: $saw('c2', { pw: 2 })" },
    ],
    [
        'put in another order, where they change what they read',
        "const r = ['c3', 'e3', 'g3']\nx: $saw('c', { fm: r.shift(), sync: r.shift() })\ny: $sine('c')",
        [
            [
                'fred',
                '|fm: r.shift(), sync: r.shift()|',
                'sync: r.shift(), fm: r.shift()',
            ],
            ['bob', "$sine('|c|", 'e'],
        ],
        {
            bob: "const r = ['c3', 'e3', 'g3']\nx: $saw('c', { fm: r.shift(), sync: r.shift() })\ny: $sine('e')",
        },
    ],
    [
        'that someone moves past one that it needs',
        'x: $midiCC({ cc: 1, channel: 2 })',
        [
            ['bob', 'cc: |1|', '7'],
            ['fred', '|cc: 7, |', ''],
            ['fred', 'channel: 2||', ', cc: 7'],
        ],
        {
            bob: 'x: $midiCC({ cc: 1, channel: 2 })',
            fred: 'x: $midiCC({ channel: 2, cc: 7 })',
        },
    ],
    [
        'deleted and written anew past what someone else wrote',
        "x: $saw('c', {\n    gate: 1,\n    pw: 2,\n})",
        [
            ['cy', '    ||gate: 1', 'fm: 3, '],
            ['cy', 'fm: 3, |gate: 1,\n    |pw', ''],
            ['ana', 'fm: 3, ||pw', 'fmMode: 4, '],
            ['cy', 'fmMode: 4, ||pw', 'gate: 5, '],
            ['ana', '|fm: 3, |fmMode', ''],
        ],
        {
            ana: "x: $saw('c', { gate: 1, fmMode: 4, pw: 2 })",
            cy: "x: $saw('c', { gate: 5, pw: 2 })",
        },
    ],
    [
        'moved past one that uses the name it binds',
        "a: $saw('c2', { fm: x := $sine('1hz'), shape: x })",
        [
            ['ana', "|fm: x := $sine('1hz'), |", ''],
            ['ana', 'shape: x||', ", fm: x := $sine('1hz')"],
            ['ben', "'|c|2", 'd'],
        ],
        {
            ana: "a: $saw('c2', { shape: x, fm: x := $sine('1hz') })",
            ben: "a: $saw('d2', { fm: x := $sine('1hz'), shape: x })",
        },
    ],
    [
        'moved past one that reads what it changes',
        "let n = 1\nconst up = () => ++n\na: $saw('c2', { fm: up(), shape: n })",
        [
            ['ana', '|fm: up(), |', ''],
            ['ana', 'shape: n||', ', fm: up()'],
            ['ben', "'|c|2", 'd'],
        ],
        {
            ana: "let n = 1\nconst up = () => ++n\na: $saw('c2', { shape: n, fm: up() })",
            ben: "let n = 1\nconst up = () => ++n\na: $saw('d2', { fm: up(), shape: n })",
        },
    ],
    [
        'moved past one, where both call what changes nothing',
        "const foo = (s) => 1\na: $saw('c2', { fm: foo`a`, shape: foo`b` })",
        [
            ['ana', '|fm: foo`a`, |', ''],
            ['ana', 'shape: foo`b`||', ', fm: foo`a`'],
            ['ben', "'|c|2", 'd'],
        ],
        {
            ana: "const foo = (s) => 1\na: $saw('c2', { shape: foo`b`, fm: foo`a` })",
            ben: "const foo = (s) => 1\na: $saw('d2', { fm: foo`a`, shape: foo`b` })",
        },
    ],
    [
        'moved past one, where both only read',
        "const cfg = { a: 1, b: 2 }\na: $saw('c2', { fm: cfg.a, shape: cfg.b, sync: $sine($`c e`) })",
        [
            ['ana', '|fm: cfg.a, |', ''],
            ['ana', 'shape: cfg.b||', ', fm: cfg.a'],
            ['ben', "'|c|2", 'd'],
        ],
        {
            ana: "const cfg = { a: 1, b: 2 }\na: $saw('c2', { shape: cfg.b, fm: cfg.a, sync: $sine($`c e`) })",
            ben: "const cfg = { a: 1, b: 2 }\na: $saw('d2', { fm: cfg.a, shape: cfg.b, sync: $sine($`c e`) })",
        },
    ],
    [
        'moved past a new one, then changed by a third',
        "a: $saw('c2', {\n    fm: 1,\n    shape: 2,\n    sync: 3,\n})",
        [
            ['ben', 'sync: 3,||', '\n    gate: 4,'],
            ['ana', 'fm: |1|', '9'],
            ['ana', '    |sync: 3,\n    |gate', ''],
            ['ana', 'gate: 4,||', '\n    sync: 3,'],
            ['cy', 'sync: |3|', '7'],
        ],
        {
            ben: "a: $saw('c2', {\n    fm: 1,\n    shape: 2,\n    sync: 3,\n    gate: 4,\n})",
            ana: "a: $saw('c2', {\n    fm: 9,\n    shape: 2,\n    sync: 3,\n})",
            cy: "a: $saw('c2', {\n    fm: 1,\n    shape: 2,\n    sync: 7,\n})",
        },
    ],
    [
        'moved, then changed by someone else',
        KEYS,
        [
            ['ann', 'ka: 1,\n|    kb: 2,\n|', ''],
            ['ann', 'kc: 3,||', '\n    kb: 2,'],
            ['ben', 'kb: |2|', '22'],
        ],
        {
            ann: 'const f = (o) => $saw(o.ka)\na: f({ ka: 1, kb: 2, kc: 3 })',
            ben: 'const f = (o) => $saw(o.ka)\na: f({ ka: 1, kc: 3, kb: 22 })',
        },
    ],
    [
        'moved down past one that someone changes',
        KEYS,
        [
            ['ann', 'ka: 1,\n|    kb: 2,\n|', ''],
            ['ann', 'kc: 3,||', '\n    kb: 2,'],
            ['ben', 'kc: |3|', '11'],
        ],
        {
            ann: 'const f = (o) => $saw(o.ka)\na: f({\n    ka: 1,\n    kc: 3,\n    kb: 2,\n})',
            ben: 'const f = (o) => $saw(o.ka)\na: f({\n    ka: 1,\n    kb: 2,\n    kc: 11,\n})',
        },
    ],
    [
        'moved up past one that someone changes',
        KEYS,
        [
            ['ann', 'kb: 2,\n|    kc: 3,\n|', ''],
            ['ann', 'ka: 1,||', '\n    kc: 3,'],
            ['ben', 'kb: |2|', '22'],
        ],
        {
            ann: 'const f = (o) => $saw(o.ka)\na: f({\n    ka: 1,\n    kc: 3,\n    kb: 2,\n})',
            ben: 'const f = (o) => $saw(o.ka)\na: f({\n    ka: 1,\n    kb: 22,\n    kc: 3,\n})',
        },
    ],
    [
        'that someone moves where they deleted another',
        "a: $saw('c2', { fm: 1, sync: 2, shape: 3 })",
        [
            ['ben', 'sync: |2|', '9'],
            ['ann', '{ |fm: 1, |', ''],
            ['ann', '{ |sync: 9, |', ''],
            ['ann', 'shape: 3||', ', sync: 9'],
        ],
        {
            ann: "a: $saw('c2', { shape: 3, sync: 9 })",
            ben: "a: $saw('c2', { fm: 1, sync: 2, shape: 3 })",
        },
    ],
    [
        'that someone moves with a value they gave another',
        "a: $saw('c2', { fm: 1, sync: 2 })",
        [
            ['ann', 'sync: 2||', ', shape: 3'],
            ['ben', 'sync: |2|', '9'],
            ['ben', '|, shape: 3|', ''],
            ['ben', '{ ||', 'shape: 3, '],
        ],
        {
            ann: "a: $saw('c2', { fm: 1, sync: 2 })",
            ben: "a: $saw('c2', { shape: 3, fm: 1, sync: 9 })",
        },
    ],
    [
        'that someone moves back beside a new one',
        "x: $saw('c2', { gate: 1, pw: 2 })",
        [
            ['ann', 'gate: 1||', ', fm: 11'],
            ['ben', '|, fm: 11|', ''],
            ['ben', 'gate: 1||', ', fm: 11'],
        ],
        {
            ann: "x: $saw('c2', { gate: 1, fm: 11, pw: 2 })",
            ben: "x: $saw('c2', { gate: 1, pw: 2 })",
        },
    ],
    [
        'that someone moves past another new one',
        "x: $saw('c2', { gate: 1, pw: 2 })",
        [
            ['ann', '{ ||', 'fm: 11, '],
            ['ann', 'gate: 1||', ', fmMode: 12'],
            ['ben', '|fm: 11, |', ''],
            ['ben', 'pw: 2||', ', fm: 11'],
        ],
        {
            ann: "x: $saw('c2', { gate: 1, fmMode: 12, pw: 2 })",
            ben: "x: $saw('c2', { gate: 1, pw: 2, fm: 11 })",
        },
    ],
    [
        'that someone moves past their own new one',
        "x: $saw('c2', { gate: 1, pw: 2 }).lpf(3)",
        [
            ['ann', '||pw', 'fm: 11, '],
            ['cy', '||gate', 'fmMode: 12, '],
            ['cy', '|gate: 1, |', ''],
            ['cy', '||pw', 'gate: 1, '],
        ],
        {
            ann: "x: $saw('c2', { gate: 1, fm: 11, pw: 2 }).lpf(3)",
            cy: "x: $saw('c2', { fmMode: 12, gate: 1, pw: 2 }).lpf(3)",
        },
    ],
    [
        'that someone moves beside one that they changed',
        "x: $saw('c2', { gate: 1, pw: 2 }).lpf(3)",
        [
            ['ann', 'pw: 2||', ', fm: 11'],
            ['ben', 'gate: |1|', '12'],
            ['ben', '|, fm: 11|', ''],
            ['ben', 'gate: 12||', ', fm: 11'],
        ],
        {
            ann: "x: $saw('c2', { gate: 1, pw: 2 }).lpf(3)",
            ben: "x: $saw('c2', { gate: 12, fm: 11, pw: 2 }).lpf(3)",
        },
    ],
    [
        'that someone moves, then someone else deletes',
        "x: $saw('c2', { gate: 1, pw: 2 }).lpf(3)",
        [
            ['ben', 'gate: |1|', '11'],
            ['ann', '||gate', 'fm: 12, '],
            ['ben', '|gate: 11, |', ''],
            ['ben', '||fm', 'gate: 11, '],
            ['ann', '|gate: 11, |', ''],
        ],
        {
            ann: "x: $saw('c2', { fm: 12, pw: 2 }).lpf(3)",
            ben: "x: $saw('c2', { gate: 1, pw: 2 }).lpf(3)",
        },
    ],
    [
        'that someone moves before someone else deletes the next',
        "x: $saw('c2', { gate: 1, pw: 2 }).lpf(3)",
        [
            ['ben', 'gate: |1|', '11'],
            ['ann', '||gate', 'fm: 12, '],
            ['ben', '|fm: 12, |', ''],
            ['ben', '||pw', 'fm: 12, '],
            ['ann', '|gate: 11, |', ''],
        ],
        {
            ann: "x: $saw('c2', { pw: 2 }).lpf(3)",
            ben: "x: $saw('c2', { gate: 1, fm: 12, pw: 2 }).lpf(3)",
        },
    ],
    [
        'that someone moves with the value that someone else gave it',
        "x: $saw('c2', { gate: 1, pw: 2 })",
        [
            ['ann', '||gate', 'fm: 11, '],
            ['ann', 'gate: |1|', '12'],
            ['ben', '|gate: 12, |', ''],
            ['ben', '||fm', 'gate: 12, '],
        ],
        {
            ann: "x: $saw('c2', { fm: 11, gate: 1, pw: 2 })",
            ben: "x: $saw('c2', { gate: 12, pw: 2 })",
        },
    ],
];

checkUpdates('entries', CASES);
