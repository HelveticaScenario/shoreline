import { describe, expect, onTestFinished, test } from 'vitest';
import type { Diagnostic } from 'vscode-languageserver-protocol';
import { diagnostic } from '@shoreline/lang';
import type { OpenDocumentState } from '../documentStore';
import { TscDiagnosticReader } from '../tscDiagnostics';
import { textAt } from './cursorText';
import { setUpDiagnostics, type Found } from './diagnosticsHarness';

const server = setUpDiagnostics();
const { diagnosticsFor, errorsIn, found } = server;

describe('type errors', () => {
    test.each<[patch: string, error: Found]>([
        [
            'const a: number = "x"\na',
            [2322, 'a', "Type 'string' is not assignable to type 'number'."],
        ],
        [
            'kick: $saw(1).nope()',
            [
                2339,
                'nope',
                "Property 'nope' does not exist on type 'CollectionWithRange'.",
            ],
        ],
        ['S_kick$2: $saw(nope)', [2304, 'nope', "Cannot find name 'nope'."]],
        [
            'g: $group()\nkick$g: $saw(nope)',
            [2304, 'nope', "Cannot find name 'nope'."],
        ],
        [
            'kick: $saw(x := nope).amp(x)',
            [2304, 'nope', "Cannot find name 'nope'."],
        ],
        [
            "kick: $saw(x := $saw('c').nope()).amp(x)",
            [
                2339,
                'nope',
                "Property 'nope' does not exist on type 'CollectionWithRange'.",
            ],
        ],
        [
            'kick: $saw(x: number := "c").amp(x)',
            [2322, 'x', "Type 'string' is not assignable to type 'number'."],
        ],
        [
            'lead: $saw(seq).amp(1)\nbass: $saw(seq := 1)',
            [
                2448,
                'seq',
                "Block-scoped variable 'seq' used before its declaration.",
            ],
        ],
        [
            'kick: $slider("x")',
            [2554, '$slider', 'Expected 4-5 arguments, but got 1.'],
        ],
        [
            'const f = (n: number) => $saw(n)\nkick: f()',
            [2554, 'f', 'Expected 1 arguments, but got 0.'],
        ],
        [
            '$sine(1).lpff(2)',
            [
                2551,
                'lpff',
                "Property 'lpff' does not exist on type 'CollectionWithRange'. Did you mean 'lpf'?",
            ],
        ],
    ])('%j', async (patch, error) => {
        expect(await errorsIn(patch)).toEqual([error]);
    });

    test('the whole text of an inline binding can be wrong', async () => {
        const [[code, text]] = await errorsIn(
            'kick: $saw(x := new Date()).amp(x)',
        );
        expect([code, text]).toEqual([2345, 'x := new Date()']);
    });

    test('untyped names raise no errors', async () => {
        expect(
            await errorsIn(`
const seqs = []
for (let i = 0; i < 3; i++) seqs.push($('c e g'))
function voice(s, { gain }, ...rest) { return $saw(s).amp(gain) }
const table = {}
table['x'] = 1
let later
later = voice('c3', { gain: 1 })
const self = () => self()
`),
        ).toEqual([]);
    });

    test('an empty array takes its type from what is put in it', async () => {
        expect(
            await errorsIn('let seq\nseq = [1]\nconst bad: string = seq\nbad'),
        ).toEqual([
            [
                2322,
                'bad',
                "Type 'number[]' is not assignable to type 'string'.",
            ],
        ]);
    });

    test('a track whose value is no signal is no error', async () => {
        expect(await found('a: 5\nb: "x"\nc: undefined')).toEqual([]);
    });

    test('code that never runs has a hint', async () => {
        const [, hint] = await diagnosticsFor(
            'function f() { return 1; console.log(2) }',
        );
        expect(hint).toMatchObject({ code: 7027, severity: 4 });
    });
});

describe('tags and links', () => {
    test('an unused name and a deprecated one are tagged', async () => {
        const items = await diagnosticsFor(
            'function f(b: number) {}\nf(1)\n/** @deprecated */\nfunction old() {}\nold()',
        );
        expect(items.map(({ code, tags }) => [code, tags])).toEqual([
            [6133, [1]],
            [6387, [2]],
        ]);
    });

    test('an error links to what it is about in the patch', async () => {
        const text =
            'kick: $saw(1)\nconst f = (a: number, b: number) => $sine(a + b)\nbass: f(1)';
        const uri = 'file:///links.sl';
        server.client.open(uri, text);
        const [error] = await server.client.diagnostics(uri);
        server.client.close(uri);
        expect(error.code).toBe(2554);
        expect(
            error.relatedInformation?.map(({ location, message }) => [
                location.uri,
                textAt(text, location.range),
                message,
            ]),
        ).toEqual([
            [uri, 'b: number', "An argument for 'b' was not provided."],
        ]);
    });

    test('a link into the lib is left out', async () => {
        const [error] = await diagnosticsFor('kick: $slider("x")');
        expect(error.code).toBe(2554);
        expect(error.relatedInformation).toBeUndefined();
    });
});

describe('what tsc says of lowered code', () => {
    const TEXT = 'a: $saw(1)\nb: [$sine(a)][0]';
    const URI = 'file:///lowered.sl';

    function open(): OpenDocumentState {
        server.client.open(URI, TEXT);
        onTestFinished(() => server.client.close(URI));
        return server.client.server['docs'].get(URI)!;
    }

    /** Reads an item that is on `at` in the lowered code of `TEXT`. */
    function read(at: string, extra: Partial<Diagnostic> = {}) {
        const doc = open();
        const start = doc.lowered.code.indexOf(at);
        expect(start).not.toBe(-1);
        const range = {
            end: doc.virtualLines.positionAt(start + at.length),
            start: doc.virtualLines.positionAt(start),
        };
        const [item] = new TscDiagnosticReader(doc, [], new Map()).read([
            { code: 1, message: 'wrong', range, severity: 1, ...extra },
        ]);
        return (
            item && [
                item.range.start.line,
                item.range.start.character,
                item.range.end.character,
                item.message,
            ]
        );
    }

    test.each([
        ['in a track call', 'const __sl_t1', 1],
        ['in the type of the first name', '__SlTap<', 0],
        ['in the type of the second name', '() => typeof __sl_t1', 1],
    ])('is an error on the label when %s', (_, at, line) => {
        expect(read(at)).toEqual([line, 0, 1, 'wrong']);
    });

    test('is left out when it is no error', () => {
        expect(read('const __sl_t1', { severity: 4 })).toBeUndefined();
    });

    test('is left out when it is a syntax error that touches one', () => {
        const doc = open();
        const range = (start: number, end: number) => ({
            end: doc.virtualLines.positionAt(end),
            start: doc.virtualLines.positionAt(start),
        });
        const at = doc.lowered.code.indexOf('$saw(1)');
        const own = diagnostic('TRACK_LABEL', { end: 9, start: 5 }, 'wrong');
        const reader = new TscDiagnosticReader(doc, [own], new Map());
        const readCode = (code: number) =>
            reader.read([
                { code, message: 'x', range: range(at, at + 7), severity: 1 },
            ]);
        expect(readCode(1005)).toEqual([]);
        expect(readCode(2304)).toHaveLength(1);
    });

    test('is left out when its label has an error of its own', () => {
        const doc = open();
        const range = {
            end: doc.virtualLines.positionAt(5),
            start: doc.virtualLines.positionAt(0),
        };
        const own = diagnostic('TAKEN_NAME', { end: 1, start: 0 }, 'taken');
        const items = [
            { code: 1, message: 'wrong', range, severity: 1 },
        ] as Diagnostic[];
        expect(
            new TscDiagnosticReader(doc, [], new Map()).read(items),
        ).toHaveLength(1);
        expect(
            new TscDiagnosticReader(doc, [own], new Map()).read(items),
        ).toEqual([]);
    });

    test.each([
        [
            "Type '__SlTap<__SlReturn<() => typeof __sl_t0>>' is wrong.",
            "Type 'TrackTap' is wrong.",
        ],
        [
            "'__sl_t1' is used in '__SlTap<typeof __sl_t1>'",
            "'b' is used in 'TrackTap'",
        ],
        ['__sl_track and __sl_bind', 'track and :='],
        [
            '__SlBus<A<B>, C>[] | __SlGroup<(x: A) => B>',
            'BusSignal[] | GroupSignal',
        ],
        [
            "'__SlMember<__SlTrack, \"x\">' of '__SlReturn'",
            "'Collection' of 'Collection'",
        ],
    ])('names nothing generated in %s', (message, expected) => {
        const said = read('$saw', { message })?.[3];
        expect(said).not.toMatch(/__sl/i);
        expect(said).toBe(expected);
    });

    test.each(['__slow', '__SlTapX', '__Slice<A>', '__sl_t9', '$__sl_track'])(
        "keeps the name %s, which is a patch's own",
        (name) => {
            const message = `Cannot find name '${name}'.`;
            expect(read('$saw', { message })?.[3]).toBe(message);
        },
    );

    test('links only into the patch', () => {
        const doc = open();
        const at = (needle: string, uri = doc.virtualUri) => {
            const start = doc.lowered.code.indexOf(needle);
            return {
                location: {
                    range: {
                        end: doc.virtualLines.positionAt(start + needle.length),
                        start: doc.virtualLines.positionAt(start),
                    },
                    uri,
                },
                message: `'${needle}' is declared here.`,
            };
        };
        const { location } = at('$sine');
        const [item] = new TscDiagnosticReader(doc, [], new Map()).read([
            {
                code: 1,
                message: 'wrong',
                range: location.range,
                relatedInformation: [
                    at('$saw'),
                    at('export {}'),
                    at('$saw', 'file:///lib.d.ts'),
                ],
                severity: 1,
            },
        ]);
        expect(item.relatedInformation).toEqual([
            {
                location: {
                    range: {
                        end: { character: 7, line: 0 },
                        start: { character: 3, line: 0 },
                    },
                    uri: URI,
                },
                message: "'$saw' is declared here.",
            },
        ]);
    });
});
