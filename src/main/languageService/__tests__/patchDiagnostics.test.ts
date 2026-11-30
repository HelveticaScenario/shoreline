/**
 * What the language server reports on patches, through the content mapper:
 * the `$'…'` diagnostic, and each buffer's own scope.
 */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { isImplicitAnyError } from '../../../shared/dsl/compilerOptions';
import { DOLLAR_QUOTE_CODE } from '../../../shared/dsl/dollarQuotes';
import { startServer, type TestServer } from './languageServerHarness';

let server: TestServer;
beforeAll(async () => {
    server = await startServer();
}, 60_000);
afterAll(() => server.close());

/** Each error as its code and the text it covers. */
async function reported(text: string) {
    const uri = await server.open(text);
    const lines = text.split('\n');
    const offset = (p: { line: number; character: number }) =>
        lines.slice(0, p.line).reduce((n, l) => n + l.length + 1, 0) +
        p.character;
    const errors = (await server.diagnostics(uri)).filter(
        (d) => d.severity === 1,
    );
    return errors.map((d) => ({
        code: Number(d.code),
        message: d.message,
        text: text.slice(offset(d.range.start), offset(d.range.end)),
    }));
}

describe("$'…' diagnostics", () => {
    test('a single-quoted pattern says to use backticks', async () => {
        expect(await reported("out: $'c e g'.saw()")).toEqual([
            {
                code: DOLLAR_QUOTE_CODE,
                message:
                    "Patterns use backticks: write $`c e g`, or call $('c e g').",
                text: "$'c e g'",
            },
        ]);
    });

    test('a double-quoted pattern as an argument', async () => {
        expect(await reported('out: $sine($"c e")')).toEqual([
            {
                code: DOLLAR_QUOTE_CODE,
                message:
                    'Patterns use backticks: write $`c e`, or call $("c e").',
                text: '$"c e"',
            },
        ]);
    });

    test('what is chained on it is checked as a pattern', async () => {
        const codes = (await reported("out: $'c e'.notAMethod()")).map(
            (d) => d.code,
        );
        expect(codes).toContain(DOLLAR_QUOTE_CODE);
        expect(codes).toContain(2339);
    });

    test('unrelated errors stay', async () => {
        expect((await reported("$'c'\nmissing.x")).map((d) => d.text)).toEqual([
            "$'c'",
            'missing',
        ]);
    });

    test('backticks and calls are left alone', async () => {
        expect(
            await reported("out: $sine($`c e`).amp($('1 0'))\nconst $a = 'x'"),
        ).toEqual([]);
    });

    test("an unclosed string keeps the parser's own error", async () => {
        const found = await reported("const p = $'c e g\nconst x = 1");
        expect(found.map((d) => d.code)).not.toContain(DOLLAR_QUOTE_CODE);
        expect(found.map((d) => d.message)).toContain(
            'Unterminated string literal.',
        );
    });
});

describe('untyped names', () => {
    test('raise only the errors the editor drops', async () => {
        const found = await reported(`
const seqs = []
for (let i = 0; i < 3; i++) seqs.push($('c e g'))
function voice(s, { gain }, ...rest) { return $saw(s).amp(gain) }
const table = {}
table['x'] = 1
let later
later = voice('c3', { gain: 1 })
const self = () => self()
`);
        expect(found.length).toBeGreaterThan(0);
        expect(found.filter((d) => !isImplicitAnyError(d.code))).toEqual([]);
    });
});

describe('scopes', () => {
    test('each buffer binds its own names', async () => {
        const first = await server.open("const tone = $saw('c3')\nout: tone");
        const second = await server.open("const tone = $saw('c4')\nout: tone");
        expect(await server.diagnostics(first)).toEqual([]);
        expect(await server.diagnostics(second)).toEqual([]);
    });
});
