import { describe, expect, test } from 'vitest';
import {
    SymbolKind,
    type DocumentSymbol,
    type FoldingRange,
    type SelectionRange,
} from 'vscode-languageserver-protocol';
import { atCursor, shown } from './cursorText';
import { client, startClient } from './sharedClient';

let opened = 0;

startClient();

async function ask<T>(
    method: string,
    text: string,
    params: object = {},
): Promise<T> {
    const uri = `file:///outline-${opened++}.sl`;
    client.open(uri, text);
    const answer = await client.request<T>(`textDocument/${method}`, {
        ...params,
        textDocument: { uri },
    });
    client.close(uri);
    return answer;
}

type Outline = [name: string, range: string, ...children: Outline[]];

function outlineOf(text: string, symbol: DocumentSymbol): Outline {
    expect(shown(text, symbol.range)).not.toBe('');
    return [
        symbol.name,
        shown(text, symbol.range),
        ...(symbol.children ?? []).map((child) => outlineOf(text, child)),
    ];
}

async function outline(text: string): Promise<Outline[]> {
    const symbols = await ask<DocumentSymbol[]>('documentSymbol', text);
    return symbols.map((symbol) => outlineOf(text, symbol));
}

describe('document symbols', () => {
    test('a track covers its statement, and a := name its value', async () => {
        const text = [
            'const a = 1',
            'S_sc: $group()',
            'bass$sc: $saw(seq := $`c2`)',
            '    .amp($perc(seq))',
            'type T = number',
        ].join('\n');
        expect(await outline(text)).toEqual([
            ['a', '0:6 a = 1'],
            ['sc', '1:0 S_sc: $group()'],
            [
                'bass',
                '2:0 bass$sc: $saw(seq := $`c2`)\n    .amp($perc(seq))',
                ['seq', '2:14 seq := $`c2`'],
            ],
            ['T', '4:0 type T = number'],
        ]);
    });

    test('names are selected where they are written', async () => {
        const text = '_kick$2: $saw(n := 1)';
        const symbols = await ask<DocumentSymbol[]>('documentSymbol', text);
        expect(
            symbols.flatMap((s) => [
                [shown(text, s.selectionRange), s.kind],
                ...(s.children ?? []).map((c) => [
                    shown(text, c.selectionRange),
                    c.kind,
                ]),
            ]),
        ).toEqual([
            ['0:1 kick', SymbolKind.Variable],
            ['0:14 n', SymbolKind.Variable],
        ]);
    });

    test("what a track's value declares is in the track", async () => {
        const text = [
            'bass: (() => {',
            "  const inner = $saw('c2')",
            '  function helper() { return 1 }',
            '  return inner',
            '})()',
            "lead: $saw('c4').pipeMix(s => { const q = s; return q })",
        ].join('\n');
        const [bass, lead] = await outline(text);
        expect(bass.slice(0, 1)).toEqual(['bass']);
        const [fn] = bass.slice(2) as Outline[];
        expect(fn.slice(2)).toEqual([
            ['inner', "1:8 inner = $saw('c2')"],
            ['helper', '2:2 function helper() { return 1 }'],
        ]);
        expect(lead.slice(0, 1)).toEqual(['lead']);
        const [callback] = lead.slice(2) as Outline[];
        expect(callback[0]).toBe('pipeMix() callback');
        expect(callback.slice(2)).toEqual([['q', '5:38 q = s']]);
    });

    test('a function that holds a := name is there in full', async () => {
        const text = 'const f = (n: number) => $saw(x := n).amp(x)';
        const [f] = await outline(text);
        expect(f.slice(0, 2)).toEqual(['f', `0:6 ${text.slice(6)}`]);
    });

    test('the function that is the value of a track is not named', async () => {
        const text = 'a: () => {\n  const q = 1\n  return $saw(q)\n}';
        expect(await outline(text)).toEqual([
            ['a', `0:0 ${text}`, ['q', '1:8 q = 1']],
        ]);
    });

    test('names like those of generated code are listed as they are', async () => {
        expect(await outline('const __sl_t5 = 1\na: $saw(1)')).toEqual([
            ['__sl_t5', '0:6 __sl_t5 = 1'],
            ['a', '1:0 a: $saw(1)'],
        ]);
        const text =
            'const __sl_t0 = 1\na: $saw((() => { const q = 1; return q })())';
        const [own, track] = await outline(text);
        expect(own).toEqual(['__sl_t0', '0:6 __sl_t0 = 1']);
        expect(JSON.stringify(track)).toContain('q = 1');
    });

    test('a patch with a broken statement keeps the others', async () => {
        const names = (
            await outline('a: $saw(1)\nconst b = (\nc: $saw(2)')
        ).map(([name]) => name);
        expect(names).toContain('a');
        expect(names).toContain('c');
        expect(names.some((name) => name.startsWith('__'))).toBe(false);
    });
});

async function folds(text: string): Promise<[number, number][]> {
    const found = await ask<FoldingRange[]>('foldingRange', text);
    return found.map(({ endLine, startLine }) => [startLine, endLine]);
}

describe('folding', () => {
    test.each<[string, string, [number, number][]]>([
        ['a one-line patch', 'kick: $saw(1)', []],
        ['a block', 'if (true) {\n  $saw(1)\n}', [[0, 1]]],
        ['a chain', 'a: $saw(1)\n  .lpf(1)\n  .amp(1)\nb: $saw(2)', [[0, 2]]],
        ['a call', 'a: $mix([\n  1,\n  2,\n])', [[0, 2]]],
        ['a comment', '/**\n * Hi\n */\nconst a = 1', [[0, 2]]],
        ['a template', 'a: $saw($`c\n  e\n`)\nb: $saw(1)', [[0, 1]]],
        [
            'a := in a block',
            'function f() {\n  $saw(x := 1)\n  return x\n}',
            [[0, 2]],
        ],
        [
            'a call in a chain',
            'a$g: $saw(x := 1)\n  .pipeMix((s) => {\n    return s\n  })\ng: $group()',
            [
                [0, 2],
                [1, 2],
            ],
        ],
        [
            'a call that starts a chain',
            'a: $mix([\n  1,\n]).lpf(1)\n  .amp(1)',
            [
                [0, 3],
                [0, 1],
            ],
        ],
        [
            'a comment in a block',
            'function f() {\n  /**\n   * Hi\n   */\n  return 1\n}',
            [
                [0, 4],
                [1, 3],
            ],
        ],
    ])('%s', async (_, text, expected) => {
        expect(await folds(text)).toEqual(expected);
    });

    test('a comment keeps its kind', async () => {
        const [fold] = await ask<FoldingRange[]>(
            'foldingRange',
            '/**\n * Hi\n */\nconst a = 1',
        );
        expect(fold.kind).toBe('comment');
    });
});

async function selections(marked: string): Promise<string[]> {
    const { position, text } = atCursor(marked);
    const [found] = await ask<SelectionRange[]>('selectionRange', text, {
        positions: [position],
    });
    const out: string[] = [];
    for (let at: SelectionRange | undefined = found; at; at = at.parent) {
        out.push(shown(text, at.range).replace(/^\S+ /, ''));
    }
    return out;
}

describe('expand selection', () => {
    test('from a name to its track and the patch', async () => {
        expect(
            await selections('kick: $saw(n|um).amp(1)\nb: $sine(2)'),
        ).toEqual([
            'num',
            '$saw(num)',
            '$saw(num).amp',
            '$saw(num).amp(1)',
            'kick: $saw(num).amp(1)',
            'kick: $saw(num).amp(1)\nb: $sine(2)',
        ]);
    });

    test('from a := name through its value', async () => {
        const found = await selections('kick: $saw(s|eq := $`c2`)');
        expect(found.slice(0, 2)).toEqual(['seq', 'seq := $`c2`']);
        expect(found).toContain('$saw(seq := $`c2`)');
    });

    test('from a label', async () => {
        expect(await selections('S_ki|ck$2: $saw(1)')).toEqual([
            'kick',
            'S_kick$2',
            'S_kick$2: $saw(1)',
        ]);
    });

    test('each position has its own', async () => {
        const text = 'a: $saw(1)\nb: $sine(2)';
        const found = await ask<SelectionRange[]>('selectionRange', text, {
            positions: [
                { character: 4, line: 0 },
                { character: 1, line: 1 },
                { character: 5, line: 1 },
            ],
        });
        expect(found.map(({ range }) => shown(text, range))).toEqual([
            '0:3 $saw',
            '1:0 b',
            '1:3 $sine',
        ]);
    });

    test('every selection is inside the next', async () => {
        const text =
            'a$g: $saw((x := 1) + 2).amp(f((y) => (z := y)))\ng: $group()';
        for (let offset = 0; offset <= text.length; offset++) {
            const marked = `${text.slice(0, offset)}|${text.slice(offset)}`;
            const { position } = atCursor(marked);
            const [found] = await ask<SelectionRange[]>(
                'selectionRange',
                text,
                { positions: [position] },
            );
            for (let at = found; at.parent; at = at.parent) {
                const { parent, range } = at;
                expect(shown(text, parent.range)).not.toBe(shown(text, range));
                const starts =
                    parent.range.start.line < range.start.line ||
                    parent.range.start.character <= range.start.character;
                const ends =
                    parent.range.end.line > range.end.line ||
                    parent.range.end.character >= range.end.character;
                expect(starts && ends, marked).toBe(true);
            }
        }
    });
});
