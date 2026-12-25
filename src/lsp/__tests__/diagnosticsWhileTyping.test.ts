import { afterEach, describe, expect, test } from 'vitest';
import { setUpDiagnostics } from './diagnosticsHarness';

const server = setUpDiagnostics();
const { errorsIn, found } = server;

describe("$'…' patterns", () => {
    test('what is chained on one is checked as a pattern', async () => {
        expect(
            (await found("out: $'c e'.notAMethod()")).map(([code, text]) => [
                code,
                text,
            ]),
        ).toEqual([
            ['SL1001', "$'c e'"],
            [2339, 'notAMethod'],
        ]);
    });

    test('unrelated errors stay', async () => {
        expect(
            (await found("a: $'c'\nb: missing.x")).map(([, text]) => text),
        ).toEqual(["$'c'", 'missing']);
    });

    test('backticks and calls are left alone', async () => {
        expect(
            await found(
                "out: $sine($`c e`).amp($('1 0'))\nconst $a = 'x'\nb: $a",
            ),
        ).toEqual([]);
    });

    test('an unclosed string is a syntax error', async () => {
        expect(
            (await errorsIn("const p = $'c e g\nconst x = 1")).map(
                ([code]) => code,
            ),
        ).toEqual(['SL1000']);
    });
});

describe('broken statements', () => {
    test.each<[patch: string, errors: [unknown, string][]]>([
        ['kick:', [['SL1000', ':']]],
        ['kick: $saw(220).', [['SL1000', '.']]],
        ['kick: $saw(nope,\nlead: $saw(1)', [['SL1000', ',']]],
        ["kick: $saw('c').lpf(\n", [['SL1000', '(']]],
        ['a-b: $saw(1)', [['SL1000', ':']]],
        ['if: $saw(1)', [['SL1000', ':']]],
        [
            'let const = 1\nkick: $saw(const)',
            [
                ['SL1000', 'const'],
                ['SL1000', 'const'],
            ],
        ],
        ['const a = 1 +\nkick: $saw(a)', [['SL1000', '+']]],
        [
            'const x = $saw(\nkick: $saw(1)\nlead: $saw(kick).nope()',
            [
                ['SL1000', '('],
                [2339, 'nope'],
            ],
        ],
        [
            'kick: $saw(nope,\nS_verb: $bus()\nconst q: string = 1\nr: q',
            [
                ['SL1000', ','],
                ['SL2002', 'S_'],
                [2322, 'q'],
            ],
        ],
    ])('%j has its syntax error alone', async (patch, errors) => {
        expect(
            (await found(patch)).map(([code, text]) => [code, text]),
        ).toEqual(errors);
    });
});

describe('a patch after an edit', () => {
    const uri = 'file:///edited.sl';
    afterEach(() => server.client.close(uri));

    test('a check right after each edit sees the tracks the edit made', async () => {
        server.client.open(uri, '', 1);
        for (let version = 2; version < 32; version++) {
            server.client.change(
                uri,
                `S_verb${version}: $bus((mix) => mix.plate())`,
                version,
            );
            expect(
                (await server.client.diagnostics(uri)).map((d) => d.message),
            ).toEqual([`verb${version} is a bus, and a bus cannot be soloed`]);
        }
    });

    test('a check that a later edit overtakes answers ContentModified', async () => {
        server.client.open(uri, 'S_verb: $bus()', 1);
        const overtaken = server.client
            .diagnostics(uri)
            .catch((err) => err.code);
        server.client.change(uri, 'S_room: $bus()', 2);
        expect(await overtaken).toBe(-32801);
        expect(
            (await server.client.diagnostics(uri)).map((d) => d.message),
        ).toEqual(['room is a bus, and a bus cannot be soloed']);
    });
});

test.each([
    ['starts with a byte order mark', '\uFEFFS_verb: $bus()'],
    [
        'holds half of a surrogate pair',
        "S_verb: $bus()\nconst _p = $('\uD800')",
    ],
])('the tracks of a patch that %s are checked', async (_name, patch) => {
    expect((await errorsIn(patch)).map(([code]) => code)).toEqual(['SL2002']);
});

test('each patch has names of its own', async () => {
    const [first, second] = ['file:///scope-1.sl', 'file:///scope-2.sl'];
    server.client.open(first, "const tone = $saw('c3')\nout: tone");
    server.client.open(second, "const tone = $saw('c4')\nout: tone");
    expect(await server.client.diagnostics(first)).toEqual([]);
    expect(await server.client.diagnostics(second)).toEqual([]);
    server.client.close(first);
    server.client.close(second);
});
