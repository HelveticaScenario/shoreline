/** Tracks, inline bindings and patterns, with comments around them. */
export const SHORELINE_SNIPPETS: readonly string[] = [
    "bass$sc: $saw(seq := $`<0 4 9 2>`.scale('a1')).amp($perc(seq))",
    "lead: $sine(p: Pattern := $('c e g'))",
    '_S_kick$2: $saw(1)',
    's_lead: $sine(2)',
    's__pad: $saw(3)',
    'S__x$drums: $saw(1)',
    '_a$3m: $saw(1)',
    "lead: 'a'",
    'lead: `a`',
    'lead: (a := 1).amp(a)',
    'lead: (a := $saw(1))',
    'lead: (($saw(1)))',
    `a := $saw('c2')
x ? $sine(b := 1).amp(b) : 0`,
    'x ? (a: T := 1) : 0',
    'x ? a := 1 : b := 2',
    '$sine(1 + (a := 2))',
    'f(a: Map</* k */ string, number> := 1)',
    `f(a: { // freq
 b: number } := 1)`,
    'f(a: /* c */ number := 1)',
    'f(a: number /* c */ := 1)',
    'f(a /* c */ := 1)',
    'f(a := /* c */ 1)',
    'f(a := 1 /* c */)',
    'f(/* c */ a := 1)',
    `f(a := // c
 1)`,
    `f(
// c
a := 1)`,
    `f(a // c
 := 1)`,
    `f(a: number // c
 := 1)`,
    "/*a*/ _S_kick /*b*/: /*c*/ $saw('c') /*d*/",
    `// lead
lead: $saw(1) // trail
// next
pad: $saw(2)`,
    `lead: // after colon
$saw(1)`,
    `lead:
// own line
$saw(1).amp(1)`,
    `lead: $saw(1)
  // one
  .amp(1) // two
  .lpf('800hz')
  // three`,
    'lead: $saw(1) /* c */;',
    "lead: $saw('c3').lpf('800hz', 2).wet(2).plate({ decay: 4, size: 3 }).wet(1)._left",
    "lead: $saw('c3').lpf('800hz', 2).wet(2).plate({ decay: 4, size: 3 }).wet(1)[0]",
    "lead: $saw('c3').lpf('800hz', 2).wet(2).plate({ decay: 4, size: 3 }).wet(1).gain",
    "f({ gain: g := 2, ['x']: h := 3, 'y': i := 4 })",
    '[a := 1, ...(b := 2)]',
    'const x = a := 1',
    'return_(a := b := 1)',
    '() => (a := 1)',
    'x = a := 1',
    '`${a := 1}`',
    'f(...(a := 1))',
    'a?.b(c := 1)',
    '(a := 1)?.b',
    '(a := 1) ? 1 : 2',
    '-(a := 1)',
    '(a := 1) as number',
    '(a := 1)!',
    'new Foo(a := 1)',
    'f<T>(a := 1)',
    'function f() { return a := 1 }',
    'for (const x of [a := 1]) {}',
    'a := (b, c)',
    'f((a := 1, b))',
    'f(a := (x) => x + 1)',
    'f(a := async () => {})',
    'f(a := { b: 1 })',
    'f(a: (x: number) => void := (x) => {})',
    "f(a: 'x' | 'y' := 'x')",
    'f(a: Aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa | Bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb := something.very.long(1, 2, 3))',
    'f(a: { b: number; c: string } := 1)',
    'f(a: A[] := [1, 2])',
    'f(a := b ? c : d)',
    'f(a := function () {})',
    'f(a := await_)',
    'if (a := 1) {}',
    'while ((a := 1)) {}',
    'switch (a := 1) { case b := 2: }',
    'throw a := 1',
    "$'c e g'",
    "lead: $'c e g'.scale('a1')",
    "lead: $sine(a := $'c e')",
    `lead: $cycle('c4 e4')



pad: $cycle("c")`,
    `const a = 1
;[1].x`,
    `lead: $saw(1)
;[a]`,
    `lead: $saw(1)
;\`x\``,
    `lead: $saw(1).amp(
  // a
)`,
    'lead: $saw(1) as any',
    'lead: a ? b : c',
    'lead: a && b',
    'lead: async () => {}',
    'lead: ({ a: 1 })',
    'lead: [1, 2]',
    'lead: a = 1',
    'lead: (class {})',
    'lead: <any>x',
    'lead: x++',
    'lead: new Foo',
    'label: for (;;) break label',
    '{ lead: $saw(1) }',
    'lead: $saw(1); pad: $saw(2);',
    `// @ts-ignore
lead: $saw(1)`,
    `// prettier-ignore
lead:   $saw(1)`,
    `lead: $saw(
// prettier-ignore
a   :=   1)`,
    '/* prettier-ignore */ x   =   1',
    `enum E { A = 1 }
namespace N { export const a = $saw(1) }
lead: $saw(E.A)`,
    'export const x = 1',
    'lead: (a, b)',
    'lead: a, b',
    '{ lead: a, (b := 1) }',
    'lead: pad: a, b',
    'f(a: 5)',
    'f(a /* 1 */ : /* 2 */ T, b)',
    'f((a: T), (b, c: T))',
    'x = [a: T, { b: (c: T) }]',
    'f(x ? (a: T) : b)',
    'f(a?: number := 1)',
    'a()\n;(b: T)',
    'a()\n;(b: T := 1)',
    '(a?: number := 1)',
    'lead: (a: T := 1)',
    'lead: (a: T)',
    'switch (x) { case y: (b: T := 1) }',
    '// c\n(a: T := 1) // d',
    'a\\u0062: $saw(1)',
    'x = a\\u{62} + 1',
    'lead: <any>(() => $saw(1))',
    'f(a := <any>((x) => x))',
    "f(`'a' \"b' `)",
    'f(`\'"`)',
    "f(`\\'`)",
    'lead: (a := 1, $sine(a))',
    'return 1',
];
