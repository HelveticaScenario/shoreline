import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import type { CompletionItem } from 'vscode-languageserver-protocol';
import { resolvePrettierOptions } from '../../shared/dsl/prettierOptions';
import { COMPLETION_CAPABILITIES } from '../completions';
import { FramedJsonRpc } from '../framedJsonRpc';
import { INITIALIZE_PARAMS } from '../tscInitialize';
import { resolveTscExecutable } from '../tscExecutable';
import { completeAt, typed } from './completionHarness';
import { client, startClient } from './sharedClient';

startClient();

const complete = (patch: string) => completeAt(client, patch);

async function itemAt(patch: string, label: string): Promise<CompletionItem> {
    const { items } = await complete(patch);
    const item = items.find((i) => i.label === label);
    if (!item) {
        throw new Error(`${label} is not offered at ${patch}`);
    }
    return item;
}

const resolve = (item: CompletionItem): Promise<CompletionItem> =>
    client.request('completionItem/resolve', item);

describe('a track that builds on itself is offered the members of a picture', () => {
    test.each([
        ['trail: trail.mult(0.9).|'],
        ['trail: trail.hue(0.1).|'],
        ['trail: trail.scale(1.02).|'],
        ['trail: trail.add($v.shape(0.1)).|'],
        ['trail: trail.mult(0.9).ble|'],
        ['trail$1: trail\n  .scale(1.02)\n  .mult(0.97)\n  .|'],
        ['trail: trail.scale(1.02).|\nkick: $saw(1)'],
        ['trail: trail.k|.add($v.shape(0.1))'],
        ['trail: trail.mult(0.9).pipe((x) => x.|)'],
        ['trail: trail.mult(0.9).pipe((x) => x.hue(0.1).|)'],
    ])('%j', async (patch) => {
        const { labels } = await complete(patch);
        expect(labels).toEqual(expect.arrayContaining(['blend', 'kaleid']));
        expect(labels).not.toContain('lpf');
    });

    test.each(['x: x.|', 'x: x.s|', 'x$1: x.|\nkick: $saw(1)'])(
        'and those of a sound before its first method: %j',
        async (patch) => {
            const { labels } = await complete(patch);
            expect(labels).toEqual(
                expect.arrayContaining(['kaleid', 'level', 'lpf', 'scale']),
            );
            expect(new Set(labels).size).toBe(labels.length);
        },
    );

    test('which show the types of the lib', async () => {
        for (const label of ['pipe', 'track']) {
            const { detail } = await resolve(await itemAt('x: x.|', label));
            expect(detail).toContain('TrackTap & VideoTrackTap');
            expect(detail).not.toContain('__');
        }
    });

    test('and only those of a sound where its methods do not tell', async () => {
        const { labels } = await complete('loop: loop.add(1).|');
        expect(labels).toContain('lpf');
    });
});

describe('a patch is offered', () => {
    test.each([
        ['modules', '$s|', '$saw'],
        ['modules in a track', 'bass: $s|', '$sine'],
        ['modules in a namespace', 'bass: $tr909.|', 'kick'],
        ['modules before a broken statement', '$s|\nx: $saw(', '$saw'],
        ['modules in a broken statement', 'x: $mix($s|\ny: $saw(1)', '$saw'],
        ['chain methods', "kick: $saw('c2').|", 'lpf'],
        ['chain methods of a pattern', '$`c e`.|', 'lpf'],
        [
            'chain methods of a := name',
            'a: $saw(b := $saw(1)).amp(b.l|)',
            'lpf',
        ],
        ['outputs', 'kick: $`c`.|', '_gate'],
        ['members of a track', "kick: $saw('c2')\nkick.|", 'level'],
        ['members of a bus', 'verb: $bus()\nverb.|', 'level'],
        ['config keys', "$saw('c2').comp({ | })", 'ratio?'],
        ['the values of a param', "$noise('|')", 'pink'],
        ['tracks', 'kick: $saw(1)\nk|', 'kick'],
        [':= names', 'a: $saw(freq := 1).amp(f|)', 'freq'],
        [
            'config keys in a := value',
            'a: $keyframes([0, 5], k := { playhead: 1, | })',
            'wrap?',
        ],
        [
            'config keys in a := value read again later',
            'riser: $noise(`white`)\n  .bpf($keyframes([`c5`, `c9`], rise := {\n    playhead: $clock.mul(0.25),\n    |\n  }), 3)\n  .amp($keyframes([0, 5], rise))',
            'wrap?',
        ],
        [
            'config keys in a := value in a := value',
            'a: $keyframes([0, 5], k := (j := { | }))',
            'playhead?',
        ],
        ['the values of a param in a := value', "$noise(n := '|')", 'pink'],
    ])('%s', async (_what, patch, label) => {
        const { labels } = await complete(patch);
        expect(labels).toContain(label);
    });

    test.each(['|', ' |', '\n|', '|\n', '﻿|'])(
        'modules in %j, which is empty',
        async (patch) => {
            const { labels } = await complete(patch);
            expect(labels).toEqual(expect.arrayContaining(['$saw', '$bus']));
        },
    );

    test.each(['// $s|', '/* $s| */', '$`c $s|`'])(
        'nothing in %s',
        async (patch) => {
            expect((await complete(patch)).labels).toEqual([]);
        },
    );

    test.each([
        '|',
        '_|',
        'kick: $saw(1)\n|',
        "kick: $saw('c2').|",
        'kick: $saw(1)\nkick.|',
        'a: (b := $saw(1))\n|',
        "$saw('c2', { | })",
        'x: $mix(|',
    ])('no name of the server itself at %j', async (patch) => {
        const { labels } = await complete(patch);
        expect(labels.filter((label) => label.startsWith('__'))).toEqual([]);
    });

    test.each(['lead: $saw(seq: num|ber := 1)', 'const c: _|'])(
        'no type of an internal module at %j',
        async (patch) => {
            const { labels } = await complete(patch);
            expect(labels).not.toContain('_clockOutputs');
        },
    );

    test.each(['sharedt|', 'localt|', 'trackt|', 'x: $saw(sharedt|)'])(
        'nothing from another open patch at %s',
        async (patch) => {
            client.open(
                'file:///other.sl',
                'export const sharedthing = 5\nconst localthing = 6\ntrackthing: $saw(1)',
            );
            const { labels } = await complete(patch);
            client.close('file:///other.sl');
            expect(labels).toContain('$saw');
            expect(labels.filter((l) => l.endsWith('thing'))).toEqual([]);
        },
    );
});

describe('a patch cannot import, so', () => {
    test.each([
        ['|', '$saw'],
        ['ex|', '$saw'],
        ['lead: $saw(imp|)', '$saw'],
        ['function f() { im| }', '$saw'],
        ['namespace N { const a = () => { ex| } }', '$saw'],
        ['namespace N { const a = 1 }\nx|', 'N'],
    ])('no word for it is offered at %j', async (patch, other) => {
        const { labels } = await complete(patch);
        expect(labels).toContain(other);
        expect(labels).not.toContain('import');
        expect(labels).not.toContain('export');
    });

    test.each([
        "import('./|')",
        "import './|'",
        "import x from './|'",
        "import x from './|",
        "import x from '../|'",
        "let a: import('./|')",
        "import x = require('./|')",
        "export * from './|'",
        "export { a } from './|'",
        "require('./|')",
        '/// <reference path="./|" />',
        '/** @type {import("./|")} */\nlet a = 1',
        'import |',
        'import type |',
        "import { | } from './x'",
    ])('nothing is offered at %j', async (patch) => {
        client.open('file:///other.sl', 'export const other = 1');
        const { labels } = await complete(patch);
        client.close('file:///other.sl');
        expect(labels).toEqual([]);
    });
});

test.each(['namespace N { ex| }', 'namespace N { | }'])(
    'export is offered at %j',
    async (patch) => {
        expect((await complete(patch)).labels).toContain('export');
    },
);

test('a member can be named as a keyword is', async () => {
    const { labels } = await complete(
        'const o = { export: 1, import: 2 }\no.|',
    );
    expect(labels).toEqual(expect.arrayContaining(['export', 'import']));
});

test('an item replaces the text of the patch', async () => {
    const { accept } = await complete("x: $noise('pi|nk')");
    expect(accept('white')).toBe("x: $noise('white')");
    const item = await itemAt('bass: (n := $noise("|"))', 'white');
    expect(item.textEdit).toEqual({
        newText: 'white',
        range: {
            end: { character: 20, line: 0 },
            start: { character: 20, line: 0 },
        },
    });
});

test.each([
    ['$comp', '$c|', 'experimental'],
    ['comp', '$saw(1).c|', 'experimental'],
    ['$saw', '$s|', undefined],
    ['comp', '$`c`.c|', 'experimental'],
    ['comp', "$group((mix) => mix.lpfLadder('c6').c|)", 'experimental'],
    ['$comp', '{ const $comp = 1 }\n$c|', 'experimental'],
    ['comp', 'const x = { comp: 1 }\nx.|', undefined],
    ['comp', 'const x = { comp() {} }\nx.|', undefined],
    ['comp', 'class X { comp() {} }\nnew X().|', undefined],
    ['comp', 'namespace x { export function comp() {} }\nx.|', undefined],
    ['comp', 'function comp() {}\nc|', undefined],
    ['$comp', 'function $comp() {}\n$c|', undefined],
    ['$comp', 'function f() {\n  function $comp() {}\n  $c|\n}', undefined],
    ['$comp', 'const x = { $comp() {} }\nx.|', undefined],
])('%s at %s is marked %s', async (label, patch, mark) => {
    const item = await itemAt(patch, label);
    expect(item.labelDetails?.description).toBe(mark);
});

test('a config key is put in by its name alone', async () => {
    const item = await itemAt("$saw('c2').comp({ | })", 'ratio?');
    expect(item).toMatchObject({ filterText: 'ratio', insertText: 'ratio' });
});

describe('resolving an item', () => {
    test.each([
        ['a: $saw(freq := 220).amp(f|)', 'freq', 'freq: 220'],
        ['a: $saw(notes := $`c e`).amp(n|)', 'notes', 'notes: Pattern'],
        ['a: $saw(freq: number := 220).amp(f|)', 'freq', 'freq: number'],
        [
            'a: {\n  const g = () => $saw(f|)\n  $saw(freq := 220)\n}',
            'freq',
            'freq: 220',
        ],
    ])('%s shows the := name %s as %s', async (patch, label, detail) => {
        const item = await itemAt(patch, label);
        expect(item.detail).toBe(detail);
        expect((await resolve(item)).detail).toBe(detail);
    });

    test('adds its docs, whose links open the Docs panel', async () => {
        const item = await resolve(await itemAt('$c|', '$comp'));
        expect(item.detail).toContain('function $comp(input:');
        const docs = (item.documentation as { value: string }).value;
        expect(docs).toContain('More in the docs: [$comp](command:');
        expect(docs).not.toContain('file:');
    });

    test('quotes its examples as Format Document would', async () => {
        client.server.updateSettings(
            resolvePrettierOptions({ quotes: 'double' }),
        );
        const item = await resolve(await itemAt('$c|', '$comp'));
        client.server.updateSettings(resolvePrettierOptions());
        expect(item.documentation).toMatchObject({
            value: expect.stringContaining('$saw("c3:m9")'),
        });
    });

    test('shows a config key in a := value as its type', async () => {
        const item = await resolve(
            await itemAt('a: $keyframes([0, 5], k := { | })', 'wrap?'),
        );
        expect(item.detail).toBe('(property) wrap?: boolean');
    });

    test('leaves its edit where it is in the patch', async () => {
        const item = await itemAt("a: (b := $noise('|'))", 'white');
        expect((await resolve(item)).textEdit).toEqual(item.textEdit);
    });

    test('leaves one of a closed patch as it was', async () => {
        const item = await itemAt('$c|', '$comp');
        await complete('|');
        expect(await resolve(item)).toEqual(item);
    });

    test('changes nothing in one the checker did not give', async () => {
        client.server.updateMidiInputs(['Keys']);
        const item = await itemAt("$midiCV({ device: '|' })", 'Keys');
        expect(await resolve(item)).toEqual(item);
    });
});

describe('trigger characters', () => {
    const advertised =
        COMPLETION_CAPABILITIES.completionProvider!.triggerCharacters!;

    /** The ones tsc says it takes. */
    async function tscTriggers(): Promise<string[]> {
        const tsc = spawn(resolveTscExecutable(), ['--lsp', '--stdio']);
        const exited = once(tsc, 'exit');
        const answer = Promise.withResolvers<any>();
        const rpc = new FramedJsonRpc(tsc.stdout, tsc.stdin, {
            onMessage: (msg) => msg.id === 1 && answer.resolve(msg.result),
        });
        rpc.send({
            id: 1,
            jsonrpc: '2.0',
            method: 'initialize',
            params: { ...INITIALIZE_PARAMS, processId: null, rootUri: null },
        });
        const { capabilities } = await answer.promise;
        tsc.kill();
        await exited;
        return capabilities.completionProvider.triggerCharacters;
    }

    test('are ones tsc takes, and the colon before a MIDI device', async () => {
        const fromTsc = await tscTriggers();
        expect(advertised.filter((c) => !fromTsc.includes(c))).toEqual([':']);
    });

    test('a $ lists modules', async () => {
        const { labels } = await completeAt(client, 'bass: $|', typed('$'));
        expect(labels).toContain('$sine');
    });

    test('a . lists chain methods', async () => {
        const { labels } = await completeAt(
            client,
            "bass: $saw('c2').|",
            typed('.'),
        );
        expect(labels).toContain('lpf');
    });
});

test('the list is marked incomplete when tsc fails but the server has items', async () => {
    const failing = vi
        .spyOn(client.server.bridge, 'request')
        .mockRejectedValue(new Error('tsc failed'));
    onTestFinished(() => failing.mockRestore());
    const { isIncomplete, labels } = await complete('drums: $group()\nkick$|');
    expect(labels).toEqual(['drums']);
    expect(isIncomplete).toBe(true);
});

describe('a kit', () => {
    test('offers its symbols after .k', async () => {
        const { labels } = await complete(
            "const d = $`bd sd`.kit(['bd', 'sd']).fast(2)\nd.k.|",
        );
        expect(labels).toEqual(expect.arrayContaining(['bd', 'sd']));
        expect(labels).not.toContain('ch');
    });

    test('offers the default kit after .kit()', async () => {
        const { labels } = await complete('$`bd`.kit().k.|');
        expect(labels).toEqual(
            expect.arrayContaining([
                'bd',
                'sd',
                'ch',
                'oh',
                'cp',
                'rs',
                'lt',
                'ht',
            ]),
        );
    });

    test('offers .k only on kits', async () => {
        expect((await complete('$`c4`.|')).labels).not.toContain('k');
        const { labels } = await complete('$`bd`.kit().|');
        expect(labels).toContain('k');
        expect(labels).not.toContain('scale');
    });
});
