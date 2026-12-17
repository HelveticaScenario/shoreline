import { describe, expect, test } from 'vitest';
import { LSPErrorCodes, type Diagnostic } from 'vscode-languageserver-protocol';
import { LineIndex, parseShoreline } from '@shoreline/lang';
import { tokensRead } from '../../lang/__tests__/tokensRead';
import { closestName } from '../spellingFixes';
import { answerWork } from './answerWork';
import { atCursor } from './cursorText';
import { applyCodeAction, whileCheckerIsDown } from './lspTestHarness';
import { open, quickFixes } from './quickFixHarness';
import { client, startClient } from './sharedClient';

startClient();

/** The error of `code` in `text`, and the fixes there are for it. */
async function fixesFor(text: string, code: Diagnostic['code']) {
    const uri = open(text);
    const diagnostic = (await client.diagnostics(uri)).find(
        (one) => one.code === code,
    )!;
    expect(diagnostic).toBeDefined();
    const actions = await quickFixes(uri, diagnostic.range, [diagnostic]);
    return {
        fixes: actions.filter((action) => action.diagnostics !== undefined),
        uri,
    };
}

function errorsOf(diagnostics: readonly Diagnostic[]): Diagnostic[] {
    return diagnostics.filter(({ severity }) => severity === 1);
}

const OBJECT = 'const o = { foo: 1 }\n';
const TAKES_FOO = 'const f = (o: { foo?: number }) => o\n';

describe('spelling fixes', () => {
    test.each([
        [
            'a property',
            2551,
            `${OBJECT}const v = o.fooo`,
            `${OBJECT}const v = o.foo`,
        ],
        [
            'after ?.',
            2551,
            `${OBJECT}const v = o?.fooo`,
            `${OBJECT}const v = o?.foo`,
        ],
        [
            'single quotes',
            2551,
            `${OBJECT}const v = o['fooo']`,
            `${OBJECT}const v = o['foo']`,
        ],
        [
            'double quotes',
            2551,
            `${OBJECT}const v = o["fooo"]`,
            `${OBJECT}const v = o["foo"]`,
        ],
        [
            'backticks',
            2551,
            `${OBJECT}const v = o[\`fooo\`]`,
            `${OBJECT}const v = o[\`foo\`]`,
        ],
        ['a chain', 2551, `a: $saw('c3').lpff(2)`, `a: $saw('c3').lpf(2)`],
        [
            'a module of a namespace',
            2551,
            `a: $tr909.kik(1)`,
            `a: $tr909.kick(1)`,
        ],
        ['a name', 2552, `kick: $saww(220)`, `kick: $saw(220)`],
        [
            'a shorthand value',
            2552,
            'const shap = 1\nconst o = { shape }',
            'const shap = 1\nconst o = { shape: shap }',
        ],
        ['a type', 2552, 'const a: numbr = 1', 'const a: number = 1'],
        [
            'a key',
            2561,
            `${TAKES_FOO}const v = f({ fooo: 1 })`,
            `${TAKES_FOO}const v = f({ foo: 1 })`,
        ],
        [
            'a shorthand key',
            2561,
            `${TAKES_FOO}const fooo = 1\nconst v = f({ fooo })`,
            `${TAKES_FOO}const fooo = 1\nconst v = f({ foo: fooo })`,
        ],
    ])('%s', async (_name, code, text, expected) => {
        const { fixes, uri } = await fixesFor(text, code);
        expect(fixes.map(({ isPreferred }) => isPreferred)).toEqual([true]);
        const after = await applyCodeAction(client, uri, fixes[0]);
        expect(after.text).toBe(expected);
        expect(errorsOf(after.diagnostics)).toEqual([]);
    });

    test('quotes in a name are escaped', async () => {
        const text = `const o = { "it's a": 1 }\nconst v = o['its a']`;
        const uri = open(text);
        const lines = new LineIndex(text);
        const start = text.indexOf("'its");
        const [fix] = await quickFixes(
            uri,
            {
                end: lines.positionAt(start + 7),
                start: lines.positionAt(start),
            },
            [
                {
                    code: 2551,
                    message: `Property 'its a' does not exist on type 'O'. Did you mean 'it's a'?`,
                    range: {
                        end: lines.positionAt(start + 7),
                        start: lines.positionAt(start),
                    },
                },
            ],
        );
        const after = await applyCodeAction(client, uri, fix);
        expect(after.text).toBe(
            `const o = { "it's a": 1 }\nconst v = o['it\\'s a']`,
        );
        expect(errorsOf(after.diagnostics)).toEqual([]);
    });

    test.each([
        [
            'a name',
            'const frequency = 1\na: $sine(frqncy)',
            'frequency',
            'const frequency = 1\na: $sine(frequency)',
        ],
        [
            'a type',
            'const frequency = 1\ntype Frequency = 1\nconst a: Frqncy = 1',
            'Frequency',
            'const frequency = 1\ntype Frequency = 1\nconst a: Frequency = 1',
        ],
    ])('%s in scope no error suggests', async (_name, text, name, expected) => {
        const { fixes, uri } = await fixesFor(text, 2304);
        expect(fixes.map((fix) => [fix.title, fix.isPreferred])).toEqual([
            [`Change spelling to '${name}'`, false],
        ]);
        const after = await applyCodeAction(client, uri, fixes[0]);
        expect(after.text).toBe(expected);
        expect(errorsOf(after.diagnostics)).toEqual([]);
    });

    test.each([
        [`a: $saw('c3').lfp(2)`, `a: $saw('c3').lpf(2)`],
        ['const v = console.lgo(1)', 'const v = console.log(1)'],
        [
            'const v = { const { fooo } = { foo: 1 }; fooo }',
            'const v = { const { foo: fooo } = { foo: 1 }; fooo }',
        ],
        [
            'const v = { const { fooo: x } = { foo: 1 }; x }',
            'const v = { const { foo: x } = { foo: 1 }; x }',
        ],
        [
            `const v = { const { 'fooo': x } = { foo: 1 }; x }`,
            `const v = { const { 'foo': x } = { foo: 1 }; x }`,
        ],
        [
            'const v = { const { a: { fooo } } = { a: { foo: 1 } }; fooo }',
            'const v = { const { a: { foo: fooo } } = { a: { foo: 1 } }; fooo }',
        ],
        [
            'const f = ({ fooo = 1 }: { foo?: number }) => fooo',
            'const f = ({ foo: fooo = 1 }: { foo?: number }) => fooo',
        ],
        [
            'const v = { for (const { fooo } of [{ foo: 1 }]) {} }',
            'const v = { for (const { foo: fooo } of [{ foo: 1 }]) {} }',
        ],
        [
            'const v = { let fooo = 1; ({ fooo } = { foo: 1 }); fooo }',
            'const v = { let fooo = 1; ({ foo: fooo } = { foo: 1 }); fooo }',
        ],
    ])('a property no error suggests: %s', async (text, expected) => {
        const { fixes, uri } = await fixesFor(text, 2339);
        expect(fixes).toHaveLength(1);
        const after = await applyCodeAction(client, uri, fixes[0]);
        expect(after.text).toBe(expected);
        expect(errorsOf(after.diagnostics)).toEqual([]);
    });

    test.each([
        [2304, 'const v = qqq'],
        [2339, `${OBJECT}const v = o.xyz`],
        // A property is not one of the names in scope.
        [2339, `${OBJECT}const speed = 1\nconst v = o.sped`],
        [2339, 'const v = { const { xyz } = { foo: 1 }; xyz }'],
        // A name with a dash cannot follow a dot.
        [2339, `const o = { 'a-bc': 1 }\nconst v = o.a_bc`],
        // A name in scope is not a property.
        [2304, 'const A = class { frequency = 1; f() { return frequenc } }'],
    ])('nothing for %i in %s', async (code, text) => {
        const { fixes } = await fixesFor(text, code);
        expect(fixes).toEqual([]);
    });

    test.each([
        ["Cannot find name 'resonace'. Did you mean 'a b'?", 2552],
        ["Cannot find name 'resonace'. Did you mean 'a-b'?", 2552],
        [
            "Property 'resonace' does not exist. Did you mean '#resonance'?",
            2551,
        ],
    ])('nothing that would not be one name: %s', async (message, code) => {
        const uri = open('resonace');
        const range = {
            end: { character: 8, line: 0 },
            start: { character: 0, line: 0 },
        };
        expect(
            await quickFixes(uri, range, [{ code, message, range }]),
        ).toEqual([]);
    });

    test('nothing that adds a syntax error', async () => {
        const uri = open('const resonace = 1');
        const range = {
            end: { character: 14, line: 0 },
            start: { character: 6, line: 0 },
        };
        expect(
            await quickFixes(uri, range, [
                {
                    code: 2552,
                    message:
                        "Cannot find name 'resonace'. Did you mean 'class'?",
                    range,
                },
            ]),
        ).toEqual([]);
    });

    test.each([
        ['Width', ['width', 'widths'], 'width'],
        ['a', ['b', 'ab'], null],
        ['abc', ['abd', 'xyz'], 'abd'],
    ])('%s is closest, of %j, to %s', (written, names, expected) => {
        expect(closestName(written, names)).toBe(expected);
    });
});

describe('quote fixes', () => {
    test.each([
        [
            "kick: $tr909.kick($'0 0').lpf(800)\n",
            'kick: $tr909.kick($`0 0`).lpf(800)\n',
        ],
        ['$sine($"c e")', '$sine($`c e`)'],
        ["$sine($'c\\' `e`')", "$sine($`c' \\`e\\``)"],
    ])('%s', async (text, expected) => {
        const { fixes, uri } = await fixesFor(text, 'SL1001');
        expect(fixes.map((fix) => [fix.title, fix.isPreferred])).toEqual([
            ['Replace quotes with backticks', true],
        ]);
        const after = await applyCodeAction(client, uri, fixes[0]);
        expect(after.text).toBe(expected);
        expect(after.diagnostics.map(({ code }) => code)).not.toContain(
            'SL1001',
        );
        expect(after.diagnostics.map(({ code }) => code)).not.toContain(
            'SL1000',
        );
    });
});

describe('while the type checker is down', () => {
    /** The quick fixes at `|` in a server whose type checker is not ready. */
    async function fixesWhileDown(marked: string, diagnostics: Diagnostic[]) {
        const { position, text } = atCursor(marked);
        const uri = open(text);
        return whileCheckerIsDown(client, () =>
            quickFixes(uri, { end: position, start: position }, diagnostics),
        );
    }

    test('a slider can still be turned into a value', async () => {
        const fixes = await fixesWhileDown(
            `$saw($slider('f', 'a3', 'a1', 'a5'|))`,
            [],
        );
        expect(fixes.map(({ title }) => title)).toEqual([
            `Replace $slider with $c('a3')`,
        ]);
    });

    test.each([
        `const $c = (x: number) => 'mine'\nconsole.log($slid|er('f', 1, 0, 5), $c(1))`,
        `const $toggleBtn = 1\n$bt|n('x')`,
    ])('no fix calls a name of the patch: %s', async (marked) => {
        await expect(fixesWhileDown(marked, [])).rejects.toMatchObject({
            code: LSPErrorCodes.ServerCancelled,
        });
    });

    test('the request fails when that leaves nothing', async () => {
        await expect(
            fixesWhileDown(`$pulse('a3', { width: |2 })`, []),
        ).rejects.toMatchObject({ code: LSPErrorCodes.ServerCancelled });
    });
});

describe('a longer patch adds to an answer no more than reading its added text twice', () => {
    const repeat = (count: number, text: (n: number) => string) =>
        Array.from({ length: count }, (_, n) => text(n)).join('');
    const item = (n: number) =>
        `  $saw('c${n % 6}', { shape: 1 }).lpf('${n + 1}00hz', 1),\n`;
    const voice = (n: number) =>
        `  const v${n} = $saw('c${n % 6}')\n    .lpf('${n + 1}00hz', 1)\n  v${n}.out()\n`;
    const link = (n: number) => `  .lpf('${n + 1}00hz', 1)\n`;

    test.each<[string, (size: number) => string]>([
        [
            'short statements',
            (size) =>
                `${repeat(60 * size, (n) => `v${n}: $saw('c2')\n${link(n)}  .out()\n`)}a: $comp($pulse('2hz')|)\n`,
        ],
        [
            'a long list',
            (size) =>
                `out: $mix([\n${repeat(125 * size, item)}  $comp($pulse('2hz')|),\n${repeat(125 * size, item)}]).out()\n`,
        ],
        [
            'a list on one line',
            (size) =>
                `out: $mix([${repeat(40 * size, item).replaceAll('\n', '')} $comp($pulse('2hz')|)])\n`,
        ],
        [
            'a long function',
            (size) =>
                `function f() {\n${repeat(40 * size, voice)}  $comp($pulse('2hz')|)\n${repeat(40 * size, voice)}}\n`,
        ],
        [
            // Each call around the control is a question of its own, so only
            // the calls before it grow.
            'a long chain',
            (size) =>
                `out: $saw('c2')\n${repeat(20 * size, link)}  .add($comp($pulse('2hz')|))\n${repeat(20, link)}`,
        ],
        [
            'a statement that is not finished',
            (size) =>
                `${repeat(60 * size, (n) => `v${n}: $saw('c2')\n${link(n)}`)}a: $comp($pulse('2hz'|)\n`,
        ],
    ])('in %s', async (_name, patch) => {
        const answering = async (size: number) => {
            const { position, text } = atCursor(patch(size));
            const uri = open(text);
            const range = { end: position, start: position };
            const work = await answerWork(client, uri, () =>
                quickFixes(uri, range, []),
            );
            expect(work.answer.length).toBeGreaterThan(5);
            const read = await tokensRead(() =>
                parseShoreline(text, { cache: false }),
            );
            return { ...work, read };
        };
        const short = await answering(1);
        const long = await answering(2);
        expect(long.questions).toBe(short.questions);
        expect(long.tokens - short.tokens).toBeLessThanOrEqual(
            2 * (long.read - short.read),
        );
    });
});
