/**
 * Inline bindings (`name := value`) as the language server reads them:
 * checked as the hoisted `const` they mean, and answered at the binding.
 */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { isImplicitAnyError } from '../../../shared/dsl/compilerOptions';
import { startServer, type TestServer } from './languageServerHarness';

let server: TestServer;
beforeAll(async () => {
    server = await startServer();
}, 60_000);
afterAll(() => server.close());

interface Position {
    line: number;
    character: number;
}

const offsetIn = (text: string, p: Position) =>
    text
        .split('\n')
        .slice(0, p.line)
        .reduce((n, l) => n + l.length + 1, 0) + p.character;

const positionIn = (text: string, offset: number): Position => {
    const before = text.slice(0, offset).split('\n');
    return { character: before.at(-1)!.length, line: before.length - 1 };
};

/** Each error as its code and the text it covers. */
async function errors(text: string) {
    const uri = await server.open(text);
    return (await server.diagnostics(uri))
        .filter((d) => d.severity === 1 && !isImplicitAnyError(d.code))
        .map((d) => ({
            code: Number(d.code),
            text: text.slice(
                offsetIn(text, d.range.start),
                offsetIn(text, d.range.end),
            ),
        }));
}

describe('checking', () => {
    test('a binding reads as the value it binds', async () => {
        expect(
            await errors(
                'out: $sine(seq := $`c e`).amp($perc(seq))\nout2: seq.fast(2)',
            ),
        ).toEqual([]);
    });

    test("a typed binding's value is checked against its type", async () => {
        expect(await errors('$sine(seq: number := $`c e`)')).toEqual([
            { code: 2322, text: 'seq' },
        ]);
    });

    test('a name bound twice is reported on both', async () => {
        expect(
            (await errors('$sine(a := 1)\n$saw(a := 2)')).map((e) => e.text),
        ).toEqual(['a', 'a']);
    });

    test("a binding in an expression's branch is checked in that branch", async () => {
        expect(
            await errors('const x = true\nx ? $sine(a := 1).amp(a) : 0'),
        ).toEqual([]);
        expect(
            await errors('const x = true\nx ? $sine(a := 1) : 0\na'),
        ).toEqual([{ code: 2304, text: 'a' }]);
    });

    test('a binding in a loop condition is reported as not supported yet', async () => {
        expect(await errors('while (a := false) {}')).toEqual([
            { code: 90003, text: 'a := false' },
        ]);
    });

    test('a binding inside an arrow function is checked in its body', async () => {
        expect(
            await errors('const f = (n: number) => $sine(v := n).amp(v)\nf(1)'),
        ).toEqual([]);
        expect(
            await errors('const f = (n: number) => $sine(v := n)\nv'),
        ).toEqual([{ code: 2304, text: 'v' }]);
    });

    test('a body without braces keeps its binding to itself', async () => {
        expect(await errors('if (true) $sine(a := 1).amp(a)\na')).toEqual([
            { code: 2304, text: 'a' },
        ]);
    });

    test('a mistake after a binding is reported where it is written', async () => {
        expect(await errors('$sine(a := 1)\nmissing.x')).toEqual([
            { code: 2304, text: 'missing' },
        ]);
    });
});

describe('answers at a binding', () => {
    const source = 'out: $sine(seq := $`c e`).amp($perc(seq))';
    const name = source.indexOf('seq');
    const use = source.lastIndexOf('seq');

    test('hover on a use shows the bound type', async () => {
        const uri = await server.open(source);
        const hover = await server.request<{ contents: { value: string } }>(
            'textDocument/hover',
            { position: positionIn(source, use + 1), textDocument: { uri } },
        );
        expect(hover.contents.value).toContain('const seq: Pattern');
    });

    test('definition from a use is the binding', async () => {
        const uri = await server.open(source);
        const found = await server.request<
            {
                targetSelectionRange?: { start: Position };
                range?: { start: Position };
            }[]
        >('textDocument/definition', {
            position: positionIn(source, use + 1),
            textDocument: { uri },
        });
        const start =
            found[0].targetSelectionRange?.start ?? found[0].range!.start;
        expect(offsetIn(source, start)).toBe(name);
    });

    test('rename from a use renames the binding and every use', async () => {
        const uri = await server.open(source);
        const edit = await server.request<{
            changes?: Record<string, { range: { start: Position } }[]>;
            documentChanges?: { edits: { range: { start: Position } }[] }[];
        }>('textDocument/rename', {
            newName: 'notes',
            position: positionIn(source, use + 1),
            textDocument: { uri },
        });
        const edits =
            edit.documentChanges?.flatMap((c) => c.edits) ??
            Object.values(edit.changes ?? {}).flat();
        expect(
            edits
                .map((e) => offsetIn(source, e.range.start))
                .sort((a, b) => a - b),
        ).toEqual([name, use]);
    });
});
