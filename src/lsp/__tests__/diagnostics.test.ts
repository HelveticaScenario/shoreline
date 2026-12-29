import { describe, expect, test } from 'vitest';
import { textAt } from './cursorText';
import { setUpDiagnostics, type Found } from './diagnosticsHarness';

const server = setUpDiagnostics();
const { errorsIn, found } = server;

const workedPatch = [
    'const KEY = (octave?: number) => `a${octave}(dorian)`',
    '$setTempo(130)',
    '',
    'const seq = $`<0 4 9 2>`.scale(KEY(1))',
    'kick: $tr909.kick($`0 0 0 <0!3 [0 0]>`)',
    'bass$sc: $saw(seq).amp($perc(seq))',
    'sc: $group((mix) => mix.comp({ sidechain: kick })).track({ gain: 4.7 })',
    'verb: $bus((mix) => mix.plate())',
    'lead: $sine(seq).track({ sends: [verb, 2] })',
].join('\n');

test('worked example patch has zero type or Shoreline diagnostics', async () => {
    expect(await found(workedPatch)).toEqual([]);
});

test('allows non-erasable TypeScript and untyped parameters', async () => {
    expect(
        await found(
            'enum Mode { A, B }\nnamespace U { export const f = 2 }\nclass P { constructor(public f: number) {} }\nkick: $saw(Mode.A + U.f + new P(3).f)',
        ),
    ).toEqual([]);
    expect(await found('const fn = (x) => $saw(x)\nkick: fn(220)')).toEqual([]);
});

test('allows numbered pictures, and settings of the finished screen', async () => {
    expect(
        await found(
            [
                "loop$1: $v.src(1, { edge: 'repeat' }).scale(1.02).add($v.shape(0.1))",
                "show: $v.src(1).track({ blend: 'add' })",
                '$v.setMainOpacity(0.5)',
                "$v.setMainOpacity($slider('Fade', 1, 0, 1))",
                '$v.setEndOfChainCb((mix) => mix.add($v.src(0)).add(show))',
            ].join('\n'),
        ),
    ).toEqual([]);
});

describe('Shoreline errors', () => {
    const LABEL = 'a track label goes before a signal, a picture or a $bus';
    const NEEDS_NUMBER =
        '`$v.src` needs the number of a picture, 0 to 15, written in place, as in `$v.src(1)`';
    test.each<[name: string, patch: string, errors: Found[]]>([
        [
            'a pattern in single quotes',
            "kick: $tr909.kick($'0 0')",
            [
                [
                    'SL1001',
                    "$'0 0'",
                    "Patterns use backticks: write $`0 0`, or call $('0 0').",
                ],
            ],
        ],
        [
            'a pattern in double quotes',
            'kick: $sine($"c e")',
            [
                [
                    'SL1001',
                    '$"c e"',
                    'Patterns use backticks: write $`c e`, or call $("c e").',
                ],
            ],
        ],
        [
            'a nested label, whose name is then unknown',
            'if (true) { kick: $saw(1) }\nlead: $saw(kick)',
            [
                [
                    'SL1002',
                    'kick',
                    '`kick`: labels declare tracks, so they only go at the top level of a patch',
                ],
            ],
        ],
        [
            'a label before a declaration',
            'kick: class Kick {}\nlead: $saw(kick)\nout: new Kick()',
            [['SL1002', 'kick', `\`kick\`: ${LABEL}`]],
        ],
        [
            'a label before a loop',
            'kick: while (true) { break kick }',
            [['SL1002', 'kick', `\`kick\`: ${LABEL}`]],
        ],
        [
            'a label before two values',
            'kick: $saw(1), $saw(2)\nlead: $saw(kick)',
            [['SL1002', 'kick', '`kick`: a track takes one expression']],
        ],
        [
            'a label with no such channel',
            'kick$99: $saw(1)\nlead: $saw(kick)',
            [
                [
                    'SL1002',
                    'kick$99',
                    "`kick$99`: a stereo track's channel must be 0-62, got 99",
                ],
            ],
        ],
        [
            'two tracks of one name',
            'kick: $saw(1)\n_kick: $saw(2)\nlead: $saw(kick)',
            [
                [
                    'SL1002',
                    '_kick',
                    '`_kick`: there is already a track named kick',
                ],
            ],
        ],
        [
            'a track named as a variable is',
            'const kick = 1\nkick: $saw(2)\nlead: $saw(kick)',
            [
                [
                    'SL1002',
                    'kick',
                    '`kick`: kick is already declared, and a track label declares its name too',
                ],
            ],
        ],
        [
            'a group that no track is',
            'kick$drums: $saw(1)',
            [
                [
                    'SL1002',
                    'drums',
                    '`kick$drums`: there is no track named drums',
                ],
            ],
        ],
        [
            'a group inside itself',
            'bass$bass: $group()',
            [
                [
                    'SL1002',
                    'bass',
                    '`bass$bass`: bass plays back into bass (group cycle)',
                ],
            ],
        ],
        [
            'an inline binding in a loop condition, whose name is then unknown',
            'while (y := $sine(1)) { $saw(y) }',
            [
                [
                    'SL1003',
                    'y := $sine(1)',
                    "Inline bindings (`:=`) are not supported in a loop's condition or update yet.",
                ],
            ],
        ],
        [
            'an inline binding of something other than a name',
            'lead: $saw(3 := 4)',
            [['SL1003', ':=', '`:=` binds a name: write `name := value`.']],
        ],
        [
            'an inline binding called before it has a value',
            'lead: $saw($saw := 2)',
            [
                [
                    'SL1003',
                    '$saw',
                    '`$saw` is used before `$saw :=` gives it a value.',
                ],
            ],
        ],
        [
            'a typed := at the start of a statement, which is a track',
            'seq: Pattern := $`c2 eb2`\nlead: $saw(seq)',
            [
                [
                    'SL1007',
                    'seq: Pattern :=',
                    '`:=` names a value inside a larger expression, not a whole track. Write `const seq: Pattern = $`c2 eb2`` to name the value, or `seq: $`c2 eb2`` for a track.',
                ],
            ],
        ],
        [
            'a := as a whole track',
            'lead: n := $saw(1)',
            [
                [
                    'SL1007',
                    'lead: n :=',
                    '`:=` names a value inside a larger expression, not a whole track. Write `const lead: n = $saw(1)` to name the value, or `lead: $saw(1)` for a track.',
                ],
            ],
        ],
        [
            'a := as a whole statement',
            '{\n  x := 1\n  $saw(x)\n}',
            [
                [
                    'SL1007',
                    'x :=',
                    '`:=` names a value inside a larger expression, not a whole statement. Write `const x = 1`.',
                ],
            ],
        ],
        [
            'a typed := as a whole statement in a function',
            'const f = () => {\n  x: number := 1\n  return $saw(x)\n}\nlead: f()',
            [
                [
                    'SL1007',
                    'x: number :=',
                    '`:=` names a value inside a larger expression, not a whole statement. Write `const x: number = 1`.',
                ],
            ],
        ],
        [
            'a return outside a function',
            'kick: $saw(1)\nreturn',
            [
                [
                    'SL1004',
                    'return',
                    '`return` only works inside a function. To skip tracks, comment them out.',
                ],
            ],
        ],
        [
            'an await outside a function',
            'await 1',
            [
                [
                    'SL1004',
                    'await',
                    '`await` only works inside an async function.',
                ],
            ],
        ],
        [
            'an export',
            'export = 3',
            [
                [
                    'SL1004',
                    'export',
                    'A patch cannot use `export`, except inside a namespace.',
                ],
            ],
        ],
        [
            'an argument with a name',
            'kick: $saw(freq: pitch)',
            [
                [
                    'SL1004',
                    'freq: pitch',
                    '`freq: pitch` is not a value. Write `pitch`, or `{ freq: pitch }` for an option.',
                ],
            ],
        ],
        [
            'a control whose label is no literal',
            'const name = "cutoff"\nkick: $saw($slider(name, 1, 0, 5))',
            [
                [
                    'SL1005',
                    'name',
                    '$slider() label (argument 1) must be a string literal',
                ],
            ],
        ],
        [
            'a control with an argument of the wrong type',
            'kick: $saw($slider(1, 2, 0, 5))',
            [
                [
                    'SL1005',
                    '1',
                    '$slider() label (argument 1) must be a string literal',
                ],
            ],
        ],
        [
            "a track named as one of JavaScript's globals is",
            'console: $sine(220)',
            [
                [
                    'SL2001',
                    'console',
                    'console is already taken, so this track label cannot bind it',
                ],
            ],
        ],
        [
            'a soloed bus',
            'S_verb: $bus((mix) => mix.plate())',
            [['SL2002', 'S_', 'verb is a bus, and a bus cannot be soloed']],
        ],
        [
            'a bus in a group',
            'sc: $group()\nverb$sc: $bus((mix) => mix.plate())',
            [
                [
                    'SL2003',
                    'sc',
                    'verb is a bus, and a bus cannot play into a group',
                ],
            ],
        ],
        [
            'a group that is another kind of track',
            'kick: $saw(110)\nbass$kick: $saw(220)',
            [
                [
                    'SL2004',
                    'kick',
                    'kick is not a group. A group is a track whose value is $group()',
                ],
            ],
        ],
        [
            'a picture that plays into a group of sounds',
            'drums: $group()\npic$drums: $v.osc(1)',
            [
                [
                    'SL1002',
                    'drums',
                    '`pic$drums`: drums is a group of sounds, from $group(). Only a sound can play into it: a picture plays into a $v.group()',
                ],
            ],
        ],
        [
            'a picture without a number',
            'back: $v.osc(1)\nshow: $v.src()',
            [['SL1009', 'src', NEEDS_NUMBER]],
        ],
        [
            'a picture by a number worked out elsewhere',
            'const n: number = 1\nloop$1: $v.osc(1)\nshow: $v.src(n)',
            [['SL1009', 'n', NEEDS_NUMBER]],
        ],
        [
            'a picture by a text',
            "loop$1: $v.osc(1)\nshow: $v.src('1')",
            [['SL1009', "'1'", NEEDS_NUMBER]],
        ],
        [
            'a picture by a list spread out',
            'loop$1: $v.osc(1)\nconst n = [1]\nshow: $v.src(...n)',
            [['SL1009', '...n', NEEDS_NUMBER]],
        ],
        [
            'a picture by a number that none has',
            'show: $v.src(16)',
            [
                [
                    'SL1009',
                    '16',
                    '`$v.src` takes the number of a picture, a whole number from 0 to 15, got 16',
                ],
            ],
        ],
        [
            'a picture that no track plays into',
            'show: $v.src(2)',
            [
                [
                    'SL1009',
                    '2',
                    'No track plays into picture 2. End the label of a picture in `$2`, as in `loop$2: $v.osc(10)`.',
                ],
            ],
        ],
        [
            'an assignment to a track',
            'kick: $saw(110)\nkick = $sine(220)',
            [[2588, 'kick', "Cannot assign to track 'kick'."]],
        ],
    ])('%s is one error', async (_name, patch, errors) => {
        expect(await found(patch)).toEqual(errors);
    });

    test.each([
        ['const __sl_t0 = 1\na: $saw(1)', '__sl_t0'],
        ['const __sl_bind = () => 1\na: $saw(b := 1).amp(b)', '__sl_bind'],
        ['const f = (__sl_x) => __sl_x', '__sl_x'],
        ['a: $saw(__sl_b := 1).amp(__sl_b)', '__sl_b'],
    ])('%j declares a name Shoreline keeps', async (patch, name) => {
        const items = await server.allDiagnosticsFor(patch);
        expect(
            items.map((item) => [
                item.code,
                textAt(patch, item.range),
                item.message,
            ]),
        ).toEqual([
            [
                'SL1006',
                name,
                `\`${name}\` cannot be declared: Shoreline keeps names that start with \`__sl_\` for itself.`,
            ],
        ]);
    });

    test('an error inside a refused inline binding shows beside it', async () => {
        expect(
            (await found('while (y := nope) { $saw(y) }')).map(
                ([code, text]) => [code, text],
            ),
        ).toEqual([
            ['SL1003', 'y := nope'],
            [2304, 'nope'],
        ]);
    });

    test('an error inside a wrong control argument shows beside it', async () => {
        expect(
            (await found("kick: $saw($slider('x', nope + 1, 0, 5))")).map(
                ([code, text]) => [code, text],
            ),
        ).toEqual([
            ['SL1005', 'nope + 1'],
            [2304, 'nope'],
        ]);
    });

    test('a name that an inline binding clashes with is one error each', async () => {
        const taken =
            '`x` is already a name here: `:=` sets a name once, like `const`.';
        expect(await errorsIn('{\n  const x = 1\n  $saw(x := 2)\n}')).toEqual([
            ['SL1003', 'x', taken],
            [2451, 'x', "Cannot redeclare block-scoped variable 'x'."],
        ]);
        expect(
            await errorsIn('{\n  function x() {}\n  $saw(x := 2)\n}'),
        ).toEqual([
            ['SL1003', 'x', taken],
            [2300, 'x', "Duplicate identifier 'x'."],
        ]);
    });

    test('a local variable named as a track is assigned as any other', async () => {
        expect(
            await errorsIn(
                'kick: $saw(1)\nfunction f() { const kick = 1; kick = 2 }\nkick = $saw(2)',
            ),
        ).toEqual([
            [2588, 'kick', "Cannot assign to 'kick' because it is a constant."],
            [2588, 'kick', "Cannot assign to track 'kick'."],
        ]);
    });
});

describe('a := value in a place that expects a type', () => {
    test('is checked as that place expects', async () => {
        expect(
            await errorsIn('a: $keyframes([0, 5], k := { playhed: 1 })'),
        ).toEqual([
            [
                2561,
                'playhed',
                expect.stringContaining("Did you mean to write 'playhead'?"),
            ],
        ]);
    });

    test('is said to be of the type it expects', async () => {
        const [[, , message]] = await errorsIn(
            'a: $keyframes([0, 5], k := { playhed: 1 })',
        );
        expect(message).toContain(
            "'playhed' does not exist in type '{ playhead?: LaneSum<Signal>;",
        );
    });

    test('can expect a type declared where it is', async () => {
        expect(
            await errorsIn(
                'const f = () => {\n  type K = { a: number }\n  const g = (k: K) => k\n  return g(x := { a: 1 })\n}\nlead: $saw(f().a)',
            ),
        ).toEqual([]);
    });

    test('that does not fit it has one error', async () => {
        expect(await errorsIn("const v = $hzToV(f := 'x')")).toEqual([
            [expect.any(Number), "f := 'x'", expect.any(String)],
        ]);
    });

    test('is checked against a type declared where it is', async () => {
        expect(
            await errorsIn(
                'type K = { a: number }\nconst g = (k: K) => k\nlead: $saw(g(x := { a: 1, b: 2 }).a)',
            ),
        ).toEqual([[2353, 'b', expect.stringContaining("in type 'K'")]]);
    });

    test.each([
        [
            'a type of the same name as one in the library',
            'type Signal = string\na: $keyframes([0, 5], k := { playhead: 1 })',
        ],
        [
            'a type of the same name where it is',
            'type K = { a: number }\nconst g = (k: K) => 1\nconst h = () => {\n  type K = { b: string }\n  return g(x := { a: 1 })\n}\nlead: $saw(h())',
        ],
    ])('is not checked against %s', async (_, patch) => {
        expect(await errorsIn(patch)).toEqual([]);
    });

    test('is checked as before where its type cannot be written', async () => {
        expect(
            await errorsIn(
                'const mk = () => {\n  type K = { a?: number }\n  return (k: K) => k\n}\nconst g = mk()\nlead: $saw(g(x := { a: "s" }).a ?? 1)',
            ),
        ).toEqual([
            [expect.any(Number), expect.any(String), expect.any(String)],
        ]);
    });

    test('that is asserted to a type is not checked against it', async () => {
        expect(
            await errorsIn(
                'type C = { a: number }\nconst c = (k := { a: 1, b: 2 }) as C\nlead: $saw(c.a)',
            ),
        ).toEqual([]);
    });

    test('leaves its name its own type', async () => {
        expect(
            await errorsIn(
                'a: $saw(seq := $`c e`).amp($perc(seq.fast(2)))\n{\n  const x = $hzToV(f := 220)\n  const n: 220 = f\n  x + n\n}',
            ),
        ).toEqual([]);
    });
});
