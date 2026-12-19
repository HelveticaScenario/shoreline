import { expect, test } from 'vitest';
import {
    buildPatchDocumentTree,
    buildRunTable,
    buildScopes,
    extractControls,
    isIdentifier,
    lowerShoreline,
    lowerSlotsForRuntime,
    parseShoreline,
    validateShorelineAst,
    walkAst,
} from '@shoreline/lang';

/** A chain of calls nests one node in the next, as deep as the chain is long. */
const CHAIN = '.gain(1)'.repeat(5000);
const PATCH = `const a = $sine(seq := 1)${CHAIN}.gain(seq);\nlead: a.gain($slider('level', 1, 0, 2));\n`;

const parse = (source: string) => parseShoreline(source, { cache: false });

test('a chain of 5000 calls has no errors', () => {
    const parsed = parse(PATCH);
    expect(parsed.recovered).toBe(false);
    expect(validateShorelineAst(parsed).diagnostics).toEqual([]);
});

test('a chain of 5000 calls runs as it is written', () => {
    const { code } = lowerSlotsForRuntime(buildPatchDocumentTree(parse(PATCH)));
    expect(code).toBe(
        `let a;\n__sl_slot("const:a", "const", [], () => { a = __sl_in("a", () => ((() => { let seq; return $sine((seq = 1))${CHAIN}.gain(seq); })())); });\n__sl_slot("track:lead", "track", ["const:a"], () => { const __sl_t0 = __sl_track(0, __sl_in("lead", () => (a.gain($slider('level', 1, 0, 2))))); });`,
    );
});

test('each call of a chain of 3000 is in the run table', () => {
    const source = `lead: $sine(1)${'.gain(1)'.repeat(3000)}`;
    expect(buildRunTable(parse(source), []).calls).toHaveLength(3001);
});

test('the control after a chain of 5000 calls is in the panel', () => {
    expect(extractControls(PATCH).sliders.map(({ label }) => label)).toEqual([
        'level',
    ]);
});

test('names at the far end of a chain of 5000 calls resolve', () => {
    const { program } = parse(PATCH);
    const scopes = buildScopes(program);
    const resolved: string[] = [];
    walkAst(program, (node) => {
        if (isIdentifier(node) && scopes.resolve(node)) {
            resolved.push(node.name);
        }
    });
    expect(resolved).toEqual(['a', 'seq', 'seq', 'a']);
});

const nest = (open: string, close: string, depth = 30_000) =>
    `const deep = ${open.repeat(depth)}1${close.repeat(depth)}`;

test.each([
    ['round brackets', nest('(', ')')],
    ['square brackets', nest('[', ']')],
    ['objects', nest('{ a: ', ' }')],
    ['calls', nest('f(', ')')],
    ['brackets left open', nest('f(', '')],
    ['arrow functions', nest('() => ', '')],
    ['casts', nest('<any>', '')],
    ['templates', nest('`${', '}`')],
    ['blocks', `${'{'.repeat(30_000)}${'}'.repeat(30_000)}`],
])('%s nested deeper than the parser can read are an error', (_what, deep) => {
    const source = `lead: $saw(1)\n${deep}`;
    const { diagnostics, program } = parse(source);
    expect(program.body[0]).toMatchObject({ type: 'TrackStatement' });
    expect(diagnostics.map(({ message, start }) => [message, start])).toEqual([
        [
            'This statement could not be read. It may be nested too deeply.',
            source.length - deep.length,
        ],
    ]);
});

test('a control beside code nested too deeply stays in the panel', () => {
    const source = `lead: $saw($slider('level', 1, 0, 2))\n${nest('f(', ')')}`;
    expect(extractControls(source).sliders.map(({ label }) => label)).toEqual([
        'level',
    ]);
});

test('code nested too deeply after an error is left out of what tsc checks', () => {
    const source = `lead: $saw(1)\nx = 1 1 ${'['.repeat(30_000)}\nkick: $saw(2)`;
    const { code } = lowerShoreline(parse(source));
    expect(code).toContain('$saw(1)');
    expect(code).toContain('$saw(2)');
    expect(code).not.toContain('[[');
});
