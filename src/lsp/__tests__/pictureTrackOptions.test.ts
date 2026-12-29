/** What the editor offers and says of the `.track()` of a picture. */

import { describe, expect, test } from 'vitest';
import type {
    CodeAction,
    CompletionItem,
    Hover,
    MarkupContent,
    SignatureHelp,
} from 'vscode-languageserver-protocol';
import { VIDEO_TRACK_OPTIONS } from '../../shared/dsl/trackOptions';
import {
    VIDEO_BLENDS,
    VIDEO_LEVEL_RANGES,
    VIDEO_LEVELS,
} from '../../shared/video/videoMix';
import { completeAt, typed } from './completionHarness';
import { addTitles, apply, fixesAt, wrapFix } from './controlFixHarness';
import { atCursor, textAt } from './cursorText';
import { setUpDiagnostics } from './diagnosticsHarness';
import { applyCodeAction } from './lspTestHarness';
import { open, quickFixes } from './quickFixHarness';
import { runError } from './runError';
import { runRecords } from './runRecords';
import { client } from './sharedClient';
import { hints } from './signalSiteHarness';

const { errorsIn } = setUpDiagnostics();

const OPTIONS = VIDEO_TRACK_OPTIONS.map(({ name }) => name);

function ask<T>(method: string, marked: string): Promise<T> {
    const { position, text } = atCursor(marked);
    return client.request(`textDocument/${method}`, {
        position,
        textDocument: { uri: open(text) },
    });
}

const valueOf = (docs: unknown): string => (docs as MarkupContent).value;

describe('completion', () => {
    test.each([
        ['pic: $v.osc(1).track({ | })', OPTIONS],
        ['pic: $v.osc(1).track({ |', OPTIONS],
        ['back: $v.osc(1)\npic: back.track({ | })', OPTIONS],
        ['pic: $v.osc(1).track(o := { | })', OPTIONS],
        [
            'pic: $v.osc(1).track({ zoom: 1, | })',
            OPTIONS.filter((name) => name !== 'zoom'),
        ],
        ['lead: $saw(1).track({ | })', ['gain', 'pan', 'spread', 'sends']],
    ])('offers the options %j takes', async (patch, options) => {
        const { items } = await completeAt(client, patch);
        expect(items.map(({ insertText }) => insertText)).toEqual(options);
    });

    test('says what an option does, and its range', async () => {
        const { items } = await completeAt(
            client,
            'pic: $v.osc(1).track({ | })',
        );
        const item: CompletionItem = await client.request(
            'completionItem/resolve',
            items[OPTIONS.indexOf('zoom')],
        );
        expect(valueOf(item.documentation)).toContain('0..4 (default 1)');
    });

    test.each([
        ["pic: $v.osc(1).track({ blend: '|' })", "'"],
        ['pic: $v.osc(1).track({ blend: "s|" })', undefined],
        ["pic: $v.osc(1).track({ blend: '|", "'"],
        ["pic: $v.osc(1).track({ blend: b := '|' })", "'"],
    ])('offers the blends in %j', async (patch, character) => {
        const { labels } = await completeAt(
            client,
            patch,
            character ? typed(character) : undefined,
        );
        expect(labels.toSorted()).toEqual([...VIDEO_BLENDS].toSorted());
    });

    test('offers the blends before there is a quote', async () => {
        const { labels } = await completeAt(
            client,
            'pic: $v.osc(1).track({ blend: | })',
        );
        expect(labels).toEqual(
            expect.arrayContaining(VIDEO_BLENDS.map((name) => `"${name}"`)),
        );
    });
});

describe('hover', () => {
    test('on .track shows each option with its range', async () => {
        const hover = await ask<Hover>(
            'hover',
            'pic: $v.osc(1).tr|ack({ zoom: 1 })',
        );
        const shown = valueOf(hover.contents).replaceAll(/\s+/g, ' ');
        expect(shown).toContain('track(options?: VideoTrackOptions)');
        for (const { doc, name } of VIDEO_TRACK_OPTIONS) {
            expect(shown).toContain(`options.${name}`);
            expect(shown).toContain(doc);
        }
    });

    test.each(VIDEO_TRACK_OPTIONS)(
        'on $name shows what it does',
        async ({ doc, name, type }) => {
            const value = name === 'blend' ? "'add'" : '1';
            const hover = await ask<Hover>(
                'hover',
                `pic: $v.osc(1).track({ |${name}: ${value} })`,
            );
            const shown = valueOf(hover.contents);
            expect(shown).toContain(`${name}?: ${type}`);
            expect(shown).toContain(doc);
        },
    );
});

test.each([
    'pic: $v.osc(1).track(|)',
    'pic: $v.osc(1).track({ | })',
    'pic: $v.osc(1).track({ blend: "add", opacity: | })',
])('signature help shows .track at %j', async (marked) => {
    const { signatures } = await ask<SignatureHelp>('signatureHelp', marked);
    expect(signatures.map(({ label }) => label)).toEqual([
        'track(options?: VideoTrackOptions): VideoTrack',
    ]);
    expect(valueOf(signatures[0].documentation)).toContain(
        'How this picture mixes into its video track',
    );
});

describe('an error says what the run says', () => {
    /** Options that a picture's `.track()` does not take, and the text at fault. */
    const WRONG_OPTIONS: [options: string, at: string][] = [
        ["{ blend: 'dissolve' }", 'blend'],
        ['{ blend: 3 }', 'blend'],
        ['{ blend: $v.osc(1) }', 'blend'],
        ["{ blend: ['add'] }", 'blend'],
        ["{ blend: b := 'dissolve' }", 'blend'],
        ["{ x: 'left' }", 'x'],
        ['{ x: true }', 'x'],
        ['{ x: {} }', 'x'],
        ['{ x: () => 1 }', '() => 1'],
        ["{ x: true ? 'a' : 1 }", 'x'],
        ["{ ...{ x: 'left' }, y: 1 }", "{ ...{ x: 'left' }, y: 1 }"],
        // A list has an error for each part of it, and an object one inside it.
        ['{ x: [0, 1] }', 'x'],
        ['{ x: [[1]] }', 'x'],
        ['{ x: [$saw(1)] }', 'x'],
        ["{ x: ['a', $v.osc(1)] }", 'x'],
        ['{ x: { a: 1 } }', 'x'],
        ['{ opacity: $v.shape(3) }', 'opacity'],
        ["{ 'opacity': $v.shape(3) }", "'opacity'"],
        ["{ ['opacity']: $v.shape(3) }", "['opacity']"],
        ['{ gain: 1 }', 'gain'],
        ["{ 'gain': 1 }", "'gain'"],
        ["{ ['gain']: 1 }", "['gain']"],
        ['{ ...{ gain: 1 } }', '{ gain: 1 }'],
        ['{ ...{ gain: 1 }, zoom: 1 }', '{ gain: 1 }'],
        ['{ mute: true }', 'mute'],
        ['3', '3'],
        ['[1]', '[1]'],
        ['$saw(1)', '$saw(1)'],
        ['$v.osc(1)', '$v.osc(1)'],
        ['o := 3', '3'],
    ];

    test.each(WRONG_OPTIONS)('to $v.osc(1).track(%s)', async (options, at) => {
        const patch = `pic: $v.osc(1).track(${options})`;
        const said = runError(patch);
        expect(said).toMatch(/track|mask/);
        expect((await errorsIn(patch)).map(([, ...error]) => error)).toEqual([
            [at, said],
        ]);
    });

    test.each([
        ['const o = { gain: 3 }', '$v.osc(1)', 'o'],
        ['const o = { gain: 3, opacity: 1 }', '$v.osc(1)', 'o'],
        ['const o = { x: "left" }', '$v.osc(1)', 'o'],
        ['const o = { x: $v.osc(1) }', '$v.osc(1)', 'o'],
        ['const o = [1]', '$v.osc(1)', 'o'],
        ['const o = () => ({ zoom: 1, pan: 1 })', '$v.osc(1)', 'o()'],
        [
            'interface O { zoom: 1; gain: 1 }\nconst o: O = { zoom: 1, gain: 1 }',
            '$v.osc(1)',
            'o',
        ],
        ['const o = { opacity: 1, gain: 1 }', '$saw(1)', 'o'],
        ['const o = { opacity: 1 }', '$bus()', 'o'],
        ['const o = { opacity: 1, gain: 1 }', '$group()', 'o'],
        ['const o = 3', '$saw(1)', 'o'],
        ['const o = $sine(1)', '$saw(1)', 'o'],
    ])(
        'to options with a name: %s, given to %s',
        async (before, value, options) => {
            const patch = `${before}\nt: ${value}.track(${options})`;
            const said = runError(patch);
            expect(said).toMatch(/track|mask/);
            expect(
                (await errorsIn(patch)).map(([, ...error]) => error),
            ).toEqual([[options, said]]);
        },
    );

    test.each([
        ['{ fm: 2, gain: 4, mute: true }', '$saw(1)', '{ ...mix, spread: 1 }'],
        ['{ fm: 2, zoom: 1, mute: true }', '$v.osc(1)', '{ ...mix, x: 1 }'],
        ['{ fm: 2, gain: 4, mute: true }', '$saw(1)', 'mix'],
        ['{ fm: 2, zoom: 1, mute: true }', '$v.osc(1)', 'mix'],
    ])(
        'to what is left of an object: %s, given to %s as %s',
        async (preset, value, options) => {
            const patch = `const { fm, ...mix } = ${preset}\nt: ${value}.track(${options})`;
            const said = runError(patch);
            expect(said).toContain('no `mute` option');
            expect(
                (await errorsIn(patch)).map(([, ...error]) => error),
            ).toEqual([['mix', said]]);
        },
    );

    test('to each wrong option of several', async () => {
        const errors = await errorsIn(
            "pic: $v.osc(1).track({ x: $v.osc(1), hue: 0, blend: 1, y: 'a' })",
        );
        expect(errors.map(([, at]) => at)).toEqual(['x', 'blend', 'y']);
    });
});

test.each([
    ...VIDEO_BLENDS.map((blend) => `{ blend: '${blend}' }`),
    ...VIDEO_LEVELS.flatMap((level) =>
        ['9', '-9', '$saw(1)', '$`0 1`', "$slider('a', 0, 0, 1)", 'lead'].map(
            (value) => `{ ${level}: ${value} }`,
        ),
    ),
    '',
    '{}',
    'undefined',
    '{ x: undefined, blend: undefined }',
    '{ ...{ zoom: 1 }, x: 1 }',
    'o := { blend: "add", x: q := 1 }',
    'options',
    '{ ...options, zoom: 2 }',
    'mayHave',
    '{ zoom: 1 } as any',
])('$v.osc(1).track(%s) runs and has no error', async (options) => {
    const patch = [
        'lead: $saw(1)',
        "const options = { zoom: 1, blend: 'add' as const, x: $sine(1) }",
        'const mayHave = { zoom: 1 } as { zoom: number; gain?: number }',
        `pic: $v.osc(1).track(${options})`,
    ].join('\n');
    expect(runError(patch)).toBeNull();
    expect(await errorsIn(patch)).toEqual([]);
});

describe('options from any object run and have no error', () => {
    const OBJECTS: [before: string, options: string][] = [
        ['const { fm, ...o } = { fm: 2, OPTION: 1 }', 'o'],
        ['const { fm, ...o } = { fm: 2, OPTION: 1 }', '{ ...o }'],
        ['const f = ({ fm, ...o }) => o', 'f({ fm: 2, OPTION: 1 })'],
        ['namespace N { export const OPTION = 1 }', 'N'],
        ['const o: Object = { OPTION: 1 }', 'o'],
        ['const o: Record<string, number> = { OPTION: 1 }', 'o'],
        ['const o = Object.create({ OPTION: 1 })', 'o'],
        [
            'class O { #a = 1; OPTION = 1; f() {} get b() { return 1 } }',
            'new O()',
        ],
    ];

    test.each(
        OBJECTS.flatMap(([before, options]) =>
            [
                ['$saw(1)', 'gain'],
                ['$v.osc(1)', 'zoom'],
            ].map(([value, option]) =>
                [before, `t: ${value}.track(${options})`]
                    .join('\n')
                    .replace('OPTION', option),
            ),
        ),
    )('%s', async (patch) => {
        expect(runError(patch)).toBeNull();
        expect(await errorsIn(patch)).toEqual([]);
    });
});

describe('what only the editor says', () => {
    const BLENDS = `.track: \`blend\` must be one of ${VIDEO_BLENDS.join(', ')}`;

    test.each([
        ['soft light', 'softLight'],
        ['Add', 'add'],
    ])('the blend that %s may be meant as', async (written, meant) => {
        expect(
            await errorsIn(`pic: $v.osc(1).track({ blend: '${written}' })`),
        ).toEqual([[2820, 'blend', `${BLENDS}. Did you mean '${meant}'?`]]);
    });

    test.each([
        ["const o = { blend: 'add' }", 'o', 'o'],
        ["let b = 'add'", '{ blend: b }', 'blend'],
    ])('how to give a blend by a name: %s', async (before, options, at) => {
        expect(
            await errorsIn(`${before}\npic: $v.osc(1).track(${options})`),
        ).toEqual([
            [
                expect.any(Number),
                at,
                `${BLENDS}. The patch can't tell that this text is one of them: write it in the .track call, or put \`as const\` after it`,
            ],
        ]);
    });

    test('that a bus is no signal', async () => {
        expect(
            await errorsIn('verb: $bus()\npic: $v.osc(1).track({ x: verb })'),
        ).toEqual([
            [2322, 'x', expect.stringMatching(/^A bus track's name is not/)],
        ]);
    });
});

test.each([
    ['pic: $v.osc(1).track({ opactiy: 1 })', 'opactiy', 'opacity'],
    ['pic: $v.osc(1).track({ satration: 1 })', 'satration', 'saturation'],
    ['lead: $saw(1).track({ spred: 1 })', 'spred', 'spread'],
])('a misspelt option has a fix: %s', async (patch, wrong, right) => {
    const uri = open(patch);
    const [error, ...others] = await client.diagnostics(uri);
    expect(others).toEqual([]);
    expect(textAt(patch, error.range)).toBe(wrong);
    const fix = (await quickFixes(uri, error.range, [error])).find(
        ({ diagnostics }: CodeAction) => diagnostics,
    );
    const { text } = await applyCodeAction(client, uri, fix!);
    expect(text).toBe(patch.replace(wrong, right));
});

describe('a slider', () => {
    const unwrap = async (marked: string): Promise<string> => {
        const { fixes } = await fixesAt(marked);
        return apply(fixes.find(({ kind }) => kind === 'unwrap')!);
    };

    test.each(VIDEO_LEVELS)(
        'takes the place of the number in %s, and gives it back',
        async (level) => {
            const { max, min } = VIDEO_LEVEL_RANGES[level];
            const value = String((min + max) / 4);
            const number = `pic: $v.osc(1).track({ ${level}: ${value} })`;
            const { fixes } = await fixesAt(
                number.replace(`: ${value}`, `: ${value}|`),
            );
            const slider = await apply(wrapFix(fixes));
            expect(slider).toBe(
                `pic: $v.osc(1).track({ ${level}: $slider('${level}', ${value}, ${min}, ${max}) })`,
            );
            expect(await unwrap(slider.replace('$sl', '$sl|'))).toBe(number);
        },
    );

    test.each([
        ['lead: $saw(1).track({ gain: $sl|ider("a", 2, 0, 5) })', '$c(2)'],
        ['pic: $v.osc($sl|ider("a", 2, 0, 5))', '$c(2)'],
        [
            'pic: $v.osc(1).track({ x: q := $sl|ider("a", 2, 0, 5) })',
            'q := $c(2)',
        ],
        [
            'pic: $v.osc(1).track({ x: $sl|ider("a", "c4", "c3", "c5") })',
            "$c('c4')",
        ],
    ])('stays a signal elsewhere: %s', async (marked, value) => {
        expect(await unwrap(marked)).toContain(value);
    });

    test('is not offered for blend', async () => {
        const { fixes } = await fixesAt(
            "pic: $v.osc(1).track({ blend: 'a|dd' })",
        );
        expect(fixes.map(({ kind }) => kind)).not.toContain('wrap');
        expect(addTitles(fixes)).toEqual(
            VIDEO_LEVELS.map((level) => `Add slider for '${level}'`),
        );
    });
});

test.each([
    'pic: $v.osc(1).track({ opacity: $`0 1`, x: $clock })',
    'back: $v.osc(1)\npic: back.track({ x: $saw(1).plate() })',
])(
    'a signal that a picture follows has no output to choose: %s',
    async (patch) => {
        expect(await hints(patch)).toEqual([]);
        const { mono, outputs } = runRecords(patch);
        expect({ mono, outputs }).toEqual({ mono: [], outputs: [] });
    },
);

test('a signal inside one that a picture follows has its own', async () => {
    expect(
        await hints('pic: $v.osc(1).track({ x: $sine(1).amp($perc($`0`)) })'),
    ).toEqual(['p($perc($`0`‹trig›']);
});
