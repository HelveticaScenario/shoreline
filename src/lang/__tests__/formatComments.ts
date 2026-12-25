/** Comments in every place Prettier treats apart. */
export const COMMENT_SNIPPETS: readonly string[] = [
    `// top

const a = 1 // trail

/* block */
function /* n */ foo /* m */ (/* p */ a /* q */, b) /* r */ { /* s */ }`,
    `/** jsdoc
 * more
 */
function j() {}`,
    `const o = { // first
  a: 1, /* x */ b: 2,
  // dangling end
}`,
    `call(a, /* inline */ b, // trailing
 c)`,
    'foo(/* nothing */)',
    'const e = [ /* none */ ]',
    `const e2 = [
  1, // one
  2,
]`,
    `if (a) { // why
  b()
} // after
else {
  // nothing
}`,
    `switch (x) {
  // first
  case 1: // one
    a()
    break
  // before default
  default:
  // end
}`,
    `const fn = (
  a, // first
  b, /* second */
) => {
  // body
}`,
    `return_(
  // own line
  a,
)`,
    `type T = {
  // c1
  a: string // c2
  /* c3 */ b: number
}`,
    `type T2 =
  // first
  | 'a'
  // second
  | 'b'`,
    `interface I2 {
  // only
}`,
    `class C2 {
  // only
}`,
    `class C3 {
  a = 1 // one

  // two
  b() {} // three
}`,
    `import { a, // x
 b } from 'm'`,
    'function f2(/* none */) {}',
    'const x = /* pre */ 1 /* post */',
    `const y = // why
  2`,
    `let z = a // one
  .b() // two
  // three
  .c()`,
    `a(function () {
  // empty
})`,
    `const t1 = cond // c
  ? a // aa
  : b // bb`,
    '/* a */ /* b */ foo() /* c */ /* d */',
    'foo(a /* last */)',
    'foo(/* first */ a)',
    'x = (/* c */ a) => b',
    'x = (a /* c */) => b',
    'x = (a: number /* c */, /* d */ b?: string) => b',
    'async (/* c */) => {}',
    'x = <T /* c */>(a: T) => a',
    'f(/* c */ ...a)',
    'let t3: /* c */ number = 1',
    'let t4: number /* c */ = 1',
    'export /* c */ const q = 1',
    'enum E5 { A, /* c */ B /* d */ }',
    `enum E6 {
  // lead
  A = 1, // one
  // last
}`,
    'namespace N5 { /* c */ }',
    `namespace N6 {
  // own
  const a = 1
  // end
}`,
    'const g1 = f</* c */ string>(1)',
    'type M9 = { /* a */ [K in T /* b */]: /* c */ U }',
    'type F9 = (/* a */ x: /* b */ number) => /* c */ void',
    'class D9 { @a /* c */ b() {} }',
    'do { /* c */ } while (a) // d',
    'const c9 = a as /* c */ B',
    'type P9 = (/* c */ A | B)[]',
    `type P10 = ( // c
 A | B )[]`,
    'a ? /* t */ b : /* f */ c',
    'x = a /* 1 */ && /* 2 */ (b /* 3 */ && c)',
    '(/* c */ a).b',
    '(a /* c */).b',
    `(
  // c
  a
).b()`,
    '/* only */',
    '// only',
    `// a

// b`,
    `foo()

// end`,
    'const { a /* x */, b = 2 /* y */ } = c',
    'return1: for (;;) { /* c */ break /* d */ return1 }',
    'throw /* c */ a',
    'a = /** @type {X} */ (b)',
    'a = /** @type {X} */ (b.c).d',
    'const a = 1 /* c */;',
    'for (;;) { break /* c */; }',
    'foo() /* c */ ;',
    `if (a) b() /* c */; // d
foo()`,
    'for (;;) a() /* c */; /* d */ b()',
    'l: for (;;) { continue /* x */ l /* y */; /* z */ }',
    `while (a) b() /* c */;
// next
c()`,
    'function r() { return a /* c */; /* d */ }',
    'throw a /* c */; // d',
    'debugger /* c */; // d',
    'class R { a = 1 /* c */; /* d */ b /* e */; }',
    "import a from 'b' /* c */; // d",
    "export { a9 } from 'b' /* c */; /* d */",
    'const a = 1, b = 2 /* c */; // d',
    'do a(); while (b) /* c */; // d',
    'if (a) b(); /* c */ else c() /* d */;',
    '(/* c */)=>{}',
    'async function f(/* c */) { await /* x */ a }',
    'a?.b /* c */ ?.<T>(c)',
    'a /* x */ ?.<T>(c)',
    '(a?.b)?.<T>(c)',
    '(a.b)?.<T>(c)',
    'class X1 { /* a */ static /* b */ c /* d */ = /* e */ 1 /* f */; }',
    'type G7 = { a: string; /* one */ b: 1 /* two */ }',
    "enum E7 { 'x' = 1, y = 'z' /* c */, /* d */ }",
    'module /* c */ M2 {}',
    'declare /* c */ namespace /* d */ N8.P {}',
];
