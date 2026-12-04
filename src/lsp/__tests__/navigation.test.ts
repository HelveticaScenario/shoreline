import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type {
    DocumentHighlight,
    Location,
    LocationLink,
    WorkspaceEdit,
} from 'vscode-languageserver-protocol';
import { parseDocsPageUri } from '../../shared/dsl/docsIndex';
import { atCursor, cursorAt, shown } from './cursorText';
import { createLspTestClient, type LspTestClient } from './lspTestHarness';
import { client, startClient } from './sharedClient';

let opened = 0;

startClient();

async function ask<T>(
    method: string,
    marked: string,
    params: object = {},
    from = client,
): Promise<{ text: string; uri: string; answer: T }> {
    const { position, text } = atCursor(marked);
    const uri = `file:///navigation-${opened++}.sl`;
    from.open(uri, text);
    const answer = await from.request<T>(`textDocument/${method}`, {
        ...params,
        position,
        textDocument: { uri },
    });
    from.close(uri);
    return { answer, text, uri };
}

/** Each target: a Docs page, or the name in the patch and its declaration. */
async function targets(method: string, marked: string, from = client) {
    const { answer, text, uri } = await ask<LocationLink[]>(
        method,
        marked,
        {},
        from,
    );
    return answer.map((link) => {
        if (link.targetUri !== uri) {
            const page = parseDocsPageUri(link.targetUri);
            return `${page!.symbolType} ${page!.name}`;
        }
        return [
            shown(text, link.targetSelectionRange),
            shown(text, link.targetRange),
        ];
    });
}

async function references(marked: string, includeDeclaration = true) {
    const { answer, text } = await ask<Location[]>('references', marked, {
        context: { includeDeclaration },
    });
    return answer.map(({ range }) => shown(text, range)).sort();
}

async function highlights(marked: string) {
    const { answer, text } = await ask<DocumentHighlight[]>(
        'documentHighlight',
        marked,
    );
    return answer
        .map(({ kind, range }) => [shown(text, range), kind])
        .sort(([a], [b]) => (a! < b! ? -1 : 1));
}

const TRACKS = [
    'S_sc: $group()',
    'bass$sc: $saw(seq := $`c2 e2`).amp($perc(seq))',
    'lead: $sine(seq).comp({ sidechain: sc })',
].join('\n');

/** Every place that means the `sc` track. */
const SC_OFFSETS = {
    name: 2,
    'the end of the name': 4,
    'the group suffix': TRACKS.indexOf('$sc:') + 1,
    'the solo prefix': 0,
    use: TRACKS.indexOf('sidechain: sc') + 11,
};
const SC_STATEMENT = ['0:2 sc', '0:0 S_sc: $group()'];
const SC_USES = ['0:2 sc', '1:5 sc', '2:35 sc'];

/** Every place that means the `seq` name. */
const SEQ_OFFSETS = {
    'the end of the name': TRACKS.indexOf('seq :=') + 3,
    'the first use': TRACKS.indexOf('$perc(seq') + 6,
    'the last use': TRACKS.indexOf('$sine(seq') + 7,
    'the name': TRACKS.indexOf('seq :=') + 1,
};
const SEQ_USES = ['1:14 seq', '1:41 seq', '2:12 seq'];

describe('go to definition', () => {
    test.each(Object.entries(SC_OFFSETS))(
        'of a track, from %s',
        async (_, offset) => {
            const found = await targets('definition', cursorAt(TRACKS, offset));
            expect(found).toEqual([SC_STATEMENT]);
        },
    );

    test.each(Object.entries(SEQ_OFFSETS))(
        'of a := name, from %s',
        async (_, offset) => {
            const found = await targets('definition', cursorAt(TRACKS, offset));
            expect(found).toEqual([['1:14 seq', '1:14 seq := $`c2 e2`']]);
        },
    );

    test.each<[string, (string | string[])[]]>([
        // Names of the patch.
        ['const a = 1\n$saw(|a)', [['0:6 a', '0:0 const a = 1']]],
        [
            'function f() {\n  return 1\n}\nf|()',
            [['0:9 f', '0:0 function f() {\n  return 1\n}']],
        ],
        ['const f = (n: number) => $saw(|n)', [['0:11 n', '0:11 n: number']]],
        [
            'a: $saw(s := 1)\nb: $sine(s)\nc: $saw(|s)',
            [['0:8 s', '0:8 s := 1']],
        ],
        ['a: $saw(1)\n  .amp(b := 1)\n  .amp(|b)', [['1:7 b', '1:7 b := 1']]],
        [
            'a: $saw(s: number := (1))\nb: $sine(|s)',
            [['0:8 s', '0:8 s: number := (1)']],
        ],
        ['const o = { gain: 1 }\no.g|ain', [['0:12 gain', '0:12 gain: 1']]],
        ['l|ate: $saw(1)\n', [['0:0 late', '0:0 late: $saw(1)']]],
        ['a: $saw(l|ate)\nlate: $saw(1)', [['1:0 late', '1:0 late: $saw(1)']]],
        ['a: $saw(k|ick\nkick: $saw(1)', [['1:0 kick', '1:0 kick: $saw(1)']]],
        // Names of the DSL.
        ['k: $s|aw(1)', ['module $saw']],
        ['k: $tr909.k|ick(1)', ['module $tr909.kick']],
        ['k: $tr|909.kick(1)', ['namespace $tr909']],
        ['k: $saw(1).l|pf(1)', ['module $lpf']],
        ['k: $saw(1).mi.ch|orus()', ['module $mi.chorus']],
        ['$set|Tempo(120)', ['global $setTempo']],
        ['const s: Coll|ection = $saw(1)', ['type Collection']],
        ['k: $adsr(1, { att|ack: 1 })', ['module $adsr']],
        // Names with nowhere to go.
        ['con|sole.log(1)', []],
        ['Math.m|ax(1)', []],
        ['[1].m|ap(String)', []],
        ['k: $saw(1|)', []],
        ['k$|2: $saw(1)', []],
    ])('%j', async (marked, expected) => {
        expect(await targets('definition', marked)).toEqual(expected);
    });

    test('every target contains its name', async () => {
        for (let offset = 0; offset < TRACKS.length; offset++) {
            const { answer, uri } = await ask<LocationLink[]>(
                'definition',
                cursorAt(TRACKS, offset),
            );
            for (const link of answer) {
                if (link.targetUri !== uri) {
                    continue;
                }
                const { targetRange: outer, targetSelectionRange: inner } =
                    link;
                expect(outer.start.line).toBe(inner.start.line);
                expect(outer.start.character).toBeLessThanOrEqual(
                    inner.start.character,
                );
                expect(outer.end.character).toBeGreaterThanOrEqual(
                    inner.end.character,
                );
            }
        }
    });

    test('a docs example answers for the DSL and for itself', async () => {
        const uri = 'file:///shoreline-docs/examples/navigation.sl';
        client.open(uri, 'const n = 1\nk: $saw(n)');
        const at = (line: number, character: number) =>
            client.request<LocationLink[]>('textDocument/definition', {
                position: { character, line },
                textDocument: { uri },
            });
        expect((await at(1, 4))[0].targetUri).toContain('shoreline-docs-page:');
        expect((await at(1, 8))[0].targetUri).toBe(uri);
        client.close(uri);
    });
});

describe('go to type definition', () => {
    test.each<[string, (string | string[])[]]>([
        [
            'interface Voice { n: number }\nconst v: Voice = { n: 1 }\nv|',
            [['0:10 Voice', '0:10 Voice']],
        ],
        ['const s| = $`c2`', ['type Pattern']],
        ['k|ick: $saw(1)', ['type TrackTap']],
        ['|_kick: $saw(1)', ['type TrackTap']],
        ['a: $saw(s|eq := $`c2`).amp($perc(seq))', ['type Pattern']],
        ['a: $saw(seq := $`c2`).amp($perc(se|q))', ['type Pattern']],
        ['a: $saw(seq|: Pattern := $`c2`)\nb: $saw(seq)', ['type Pattern']],
        // A := name nothing reads.
        ['a: $saw(s|eq := $`c2`)', ['type Pattern']],
        ['a: $saw(|seq := $`c2`)', ['type Pattern']],
        ['a: $saw(seq|: Pattern := $`c2`)', ['type Pattern']],
        ['a: $saw(x| := (y := $`c2`))', ['type Pattern']],
        [
            'interface V { n: number }\nconst v: V = { n: 1 }\n$saw((w| := v).n)',
            [['0:10 V', '0:10 V']],
        ],
        [
            'interface V { n: number }\nconst f = (v: V, up: boolean) => $saw(w| := up ? v : $`c2`)',
            ['type Pattern', ['0:10 V', '0:10 V']],
        ],
        ['a: $saw(n| := 1)', []],
        ['const n| = 1', []],
    ])('%j', async (marked, expected) => {
        expect(await targets('typeDefinition', marked)).toEqual(expected);
    });
});

describe('go to implementation', () => {
    test.each<[marked: string, expected: unknown[]]>([
        [
            'interface V { n: number }\nclass W implements V| { n = 1 }',
            [['1:6 W', '1:0 class W implements V { n = 1 }']],
        ],
        ['a: $s|aw(1)', ['module $saw']],
        ['s|c: $group()\nlead$sc: $saw(1)', [['0:0 sc', '0:0 sc: $group()']]],
    ])('%j', async (marked, expected) => {
        expect(await targets('implementation', marked)).toEqual(expected);
    });
});

describe('references', () => {
    test.each(Object.entries(SC_OFFSETS))(
        'of a track, from %s',
        async (_, offset) => {
            const marked = cursorAt(TRACKS, offset);
            expect(await references(marked)).toEqual(SC_USES);
        },
    );

    test.each(Object.entries(SEQ_OFFSETS))(
        'of a := name, from %s',
        async (_, offset) => {
            const marked = cursorAt(TRACKS, offset);
            expect(await references(marked)).toEqual(SEQ_USES);
        },
    );

    test('only those in the patch', async () => {
        expect(await references('a: $s|aw(1)\nb: $saw(2)')).toEqual([
            '0:3 $saw',
            '1:3 $saw',
        ]);
    });

    test.each([
        ['a track', 'kick: $saw(1)\nlead: $saw(ki|ck)', ['1:11 kick']],
        ['a := name', 'lead: $saw(seq := 3)\nbass: $saw(s|eq)', ['1:11 seq']],
        ['a const', 'const seq = 3\nbass: $saw(s|eq)', ['1:11 seq']],
    ])('of %s, without its declaration', async (_, marked, expected) => {
        expect(await references(marked, false)).toEqual(expected);
    });

    test('in a loop of tracks that read each other', async () => {
        const marked = 'const f = () => $saw(aa)\na|a: f()\nbb: $saw(aa)';
        expect(await references(marked)).toEqual([
            '0:21 aa',
            '1:0 aa',
            '2:9 aa',
        ]);
    });
});

describe('highlights', () => {
    test.each(Object.entries(SC_OFFSETS))(
        'of a track, from %s',
        async (_, offset) => {
            expect(await highlights(cursorAt(TRACKS, offset))).toEqual([
                ['0:2 sc', 3],
                ['1:5 sc', 2],
                ['2:35 sc', 2],
            ]);
        },
    );

    test.each(Object.entries(SEQ_OFFSETS))(
        'of a := name, from %s',
        async (_, offset) => {
            expect(await highlights(cursorAt(TRACKS, offset))).toEqual([
                ['1:14 seq', 3],
                ['1:41 seq', 2],
                ['2:12 seq', 2],
            ]);
        },
    );

    test('of a const', async () => {
        expect(await highlights('const a| = 1\n$saw(a)')).toEqual([
            ['0:6 a', 3],
            ['1:5 a', 2],
        ]);
    });
});

describe.each(['sp ace', 'o(b)', 'C:/o', 'u~1', "it's", 'a+b@c%41', 'é'])(
    'with the session in a folder named %s',
    (name) => {
        let root: string;
        let from: LspTestClient;

        beforeAll(async () => {
            root = fs.mkdtempSync(path.join(os.tmpdir(), 'navigation-'));
            const sessionDir = path.join(root, name);
            fs.mkdirSync(sessionDir, { recursive: true });
            from = await createLspTestClient({ sessionDir });
        });

        afterAll(async () => {
            await from.dispose();
            fs.rmSync(root, { force: true, recursive: true });
        });

        test('every feature finds its names', async () => {
            const marked = cursorAt(TRACKS, SC_OFFSETS.use);
            expect(await targets('definition', marked, from)).toEqual([
                SC_STATEMENT,
            ]);
            expect(await targets('definition', 'k: $s|aw(1)', from)).toEqual([
                'module $saw',
            ]);
            expect(await targets('typeDefinition', marked, from)).toEqual([
                'type GroupTap',
            ]);
            const context = { includeDeclaration: true };
            for (const method of ['references', 'documentHighlight']) {
                const { answer } = await ask<unknown[]>(
                    method,
                    marked,
                    { context },
                    from,
                );
                expect(answer, method).toHaveLength(3);
            }
            const { answer } = await ask<WorkspaceEdit>(
                'rename',
                marked,
                { newName: 'other' },
                from,
            );
            const [change] = answer.documentChanges!;
            expect('edits' in change && change.edits).toHaveLength(3);
        });
    },
);
