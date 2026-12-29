/** What the editor offers and says of numbered pictures and the main settings. */

import { describe, expect, test } from 'vitest';
import type {
    Hover,
    MarkupContent,
    SignatureHelp,
} from 'vscode-languageserver-protocol';
import { completeAt } from './completionHarness';
import { apply, fixesAt } from './controlFixHarness';
import { atCursor } from './cursorText';
import { setUpDiagnostics } from './diagnosticsHarness';
import { open } from './quickFixHarness';
import { ask, refusal, refusesRename, renames } from './renameHarness';
import { runError } from './runError';
import { client } from './sharedClient';

const { errorsIn } = setUpDiagnostics();

const TRACKS = `loop$1: $v.osc(1)
_echo$1: $v.src(1).hue(0.1)
bass$2: $saw('c2')
back: $v.src(1)
glow$12: $v.osc(2)
`;

const FROM_1_TO_15 = Array.from({ length: 15 }, (_, i) => String(i + 1));

function askAt<T>(method: string, marked: string): Promise<T> {
    const { position, text } = atCursor(marked);
    return client.request(`textDocument/${method}`, {
        position,
        textDocument: { uri: open(text) },
    });
}

const textOf = (docs: unknown): string =>
    (docs as MarkupContent).value.replaceAll(/\s+/g, ' ');

describe('completion', () => {
    test.each([
        'a: $v.src(|)',
        'a: $v.src(|',
        'a: $v.src( |',
        'a: $v.src(1|)',
        'a: $v.src(n|)',
        "a: $v.src(|, { edge: 'repeat' })",
        'a: $v.src(|).hue(1)',
        'a: $v?.src(|)',
        'a: $v.osc($v.src(|))',
        'a: $v.src(|\nb: $saw(1)',
        'const v = $v\na: v.src(|)',
        '$v.setEndOfChainCb((mix) => mix.add($v.src(|)))',
    ])('offers the pictures that tracks play into: %j', async (patch) => {
        const { items } = await completeAt(client, TRACKS + patch);
        expect(
            items
                .toSorted((a, b) => (a.sortText! < b.sortText! ? -1 : 1))
                .map(({ detail, label }) => [label, detail]),
        ).toEqual([
            ['0', expect.stringMatching(/^Screen: back\b/)],
            ['1', 'Picture: loop, echo'],
            ['12', 'Picture: glow'],
        ]);
    });

    test.each([
        ['a: $v.src(|)', '12', 'a: $v.src(12)'],
        ['a: $v.src(1|)', '12', 'a: $v.src(12)'],
        ['a: $v.src(|1)', '12', 'a: $v.src(12)'],
        ['pic$|: $v.osc(1)', '2', 'pic$2: $v.osc(1)'],
        ['S_pic$1|: $v.osc(1)', '12', 'S_pic$12: $v.osc(1)'],
    ])('%j can become %j', async (patch, label, accepted) => {
        const { accept } = await completeAt(client, TRACKS + patch);
        expect(accept(label)).toBe(TRACKS + accepted);
    });

    test.each(['$v.src(1, |)', '$v.src(f(|))', '$v.osc(|)', '$saw(|)'])(
        'has more than numbers in %j',
        async (patch) => {
            const { labels } = await completeAt(client, `${TRACKS}a: ${patch}`);
            expect(labels).toContain('$slider');
        },
    );

    test('is no number of a $v that the patch declares', async () => {
        const { labels } = await completeAt(
            client,
            'const f = ($v: any) => $v.src(|)',
        );
        expect(labels).toContain('$slider');
    });

    test.each([
        'pic$|: $v.osc(1)',
        'pic$1|: $v.osc(1)',
        'loop$|1: $v.osc(1)',
        'const p = $v.osc(1)\npic$|: p',
    ])('offers every number of a picture for its label: %j', async (patch) => {
        const { items, labels } = await completeAt(client, patch);
        expect(labels).toEqual(FROM_1_TO_15);
        expect(new Set(items.map(({ detail }) => detail))).toEqual(
            new Set(['Picture']),
        );
    });

    test('says what else plays into a number', async () => {
        const { items } = await completeAt(client, `${TRACKS}pic$|: $v.osc(1)`);
        expect(items[0].detail).toBe('Picture: loop, echo');
        expect(items[1].detail).toBe('Picture');
    });

    test('offers the edges', async () => {
        const inObject = await completeAt(client, 'a: $v.src(0, { | })');
        expect(inObject.items.map(({ insertText }) => insertText)).toEqual([
            'edge',
        ]);
        const { labels } = await completeAt(
            client,
            "a: $v.src(0, { edge: '|' })",
        );
        expect(labels.toSorted()).toEqual(['clamp', 'mirror', 'repeat']);
    });

    test('offers what a picture has on the finished screen', async () => {
        const { labels } = await completeAt(
            client,
            '$v.setEndOfChainCb((mix) => mix.|)',
        );
        expect(labels).toEqual(expect.arrayContaining(['bloom', 'vignette']));
    });
});

const DOCS: [call: string, label: string, says: string][] = [
    [
        'src(|1)',
        'src(picture: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15, config?: {',
        'The last finished frame of a picture',
    ],
    [
        'setMainOpacity(|1)',
        'setMainOpacity(opacity: VideoLevel): void',
        'Fades the finished screen to black',
    ],
    [
        'setEndOfChainCb((mix) => |mix)',
        'setEndOfChainCb(cb: (mix: VideoSignal) => VideoSignal): void',
        'Processes the finished screen',
    ],
];

test.each(DOCS)('hover shows $v.%s', async (call, label, says) => {
    const hover = await askAt<Hover>(
        'hover',
        `back: $v.osc(1)\n$v.|${call.replace('|', '')}`,
    );
    const shown = textOf(hover.contents);
    expect(shown).toContain(label);
    expect(shown).toContain(says);
});

test.each(DOCS)('signature help shows $v.%s', async (call, label, says) => {
    const { signatures } = await askAt<SignatureHelp>(
        'signatureHelp',
        `back: $v.osc(1)\n$v.${call}`,
    );
    expect(signatures).toHaveLength(1);
    expect(signatures[0].label).toContain(label);
    expect(textOf(signatures[0].documentation)).toContain(says);
});

renames('the track of a numbered picture', [
    [
        'from its label',
        'lo|op$1: $v.src(1)\nshow: loop.hue(0.1)',
        'echo',
        'echo$1: $v.src(1)\nshow: echo.hue(0.1)',
    ],
    [
        'from the end of its name',
        'S__loop|$15: $v.src(15)',
        'echo',
        'S__echo$15: $v.src(15)',
    ],
    [
        'from a use',
        'loop$1: $v.src(1)\nshow: lo|op\n$v.setEndOfChainCb((mix) => mix.add(loop))',
        'echo',
        'echo$1: $v.src(1)\nshow: echo\n$v.setEndOfChainCb((mix) => mix.add(echo))',
    ],
]);

refusesRename('the track of a numbered picture', [
    [
        'to a name with a number',
        'lo|op$1: $v.src(1)',
        'echo$2',
        '`echo$2` is not a track name. A track name is one word that does not start with a digit or _, e.g. bass_line',
    ],
]);

const NUMBER = "Rename a track from its name, not its picture's number";

test.each(['loop$|1: $v.src(1)', 'loop$1|: $v.src(1)'])(
    'the number of %j is no name',
    async (marked) => {
        await expect(ask('prepareRename', marked)).rejects.toEqual(
            refusal(NUMBER),
        );
        await expect(ask('rename', marked, { newName: '2' })).rejects.toEqual(
            refusal(NUMBER),
        );
    },
);

describe('an error is shown once and says what the run says', () => {
    test.each([
        ['$v.src()', 'src'],
        ['$v.src(16)', '16'],
        ['$v.src(-1)', '-1'],
        ['$v.src(1.5)', '1.5'],
        ["$v.src('1')", "'1'"],
        ['$v.src(back)', 'back'],
        ['$v.src(n := 1)', 'n := 1'],
        ["$v.src($slider('a', 1, 0, 15))", "$slider('a', 1, 0, 15)"],
        ['$v.src(3)', '3'],
        ['$v.src(3).hue(1)', '3'],
        ["$v.src(0, { edge: 'around' })", 'edge'],
        ["$v.src(0, { edge: 3 as any as 'x' })", 'edge'],
        ["const v = $v\nconst p = v.src(0, { edge: 'around' })", 'edge'],
        ['$v.setEndOfChainCb(3)', '3'],
        ['$v.setEndOfChainCb(back)', 'back'],
        ['$v.setEndOfChainCb({})', '{}'],
        ['$v.setEndOfChainCb((mix) => 1)', '1'],
        ['$v.setEndOfChainCb(cb := (mix) => 1)', '1'],
        ['$v.setEndOfChainCb((mix) => ($saw(1)))', '($saw(1))'],
        ['$v.setEndOfChainCb((mix) => [mix])', '[mix]'],
        ['$v.setEndOfChainCb((mix) => $v.toCV(mix))', '$v.toCV(mix)'],
        ['$v.setEndOfChainCb((mix) => (true ? 1 : mix))', '(true ? 1 : mix)'],
        [
            '$v.setEndOfChainCb((mix) => { mix.blur() })',
            '(mix) => { mix.blur() }',
        ],
        ['$v.setEndOfChainCb((mix) => { return 1 })', '(mix) => { return 1 }'],
        ['$v.setEndOfChainCb((mix) => mix.track({ zoom: 1 }))', 'track'],
        ["$v.setMainOpacity('x')", "'x'"],
        ['$v.setMainOpacity(back)', 'back'],
        ['const v = $v\nv.setMainOpacity("x")', '"x"'],
        ['const v = $v\nv.setMainOpacity(back)', 'back'],
        ['const v = $v\nv.setEndOfChainCb((mix) => 1)', '1'],
        ['const v = $v\nconst p = v.src(16)', '16'],
        ['const f = (mix) => 1\n$v.setEndOfChainCb(f)', 'f'],
    ])('%s', async (statement, at) => {
        const patch = `back: $v.osc(1)\n${statement}`;
        const said = runError(patch);
        expect(said).not.toBeNull();
        const errors = await errorsIn(patch);
        expect(
            errors.map(([, text, message]) => [
                text,
                String(message).replace(/, got .*$/, ''),
            ]),
        ).toEqual([[at, said]]);
    });
});

test('a track that cannot be told is what the run and the editor speak of', async () => {
    const patch = 'const o = { p: $v.osc(1) }\nx$1: o.p\ny: $v.src(1)';
    const errors = await errorsIn(patch);
    expect(errors.map(([, text]) => text)).toEqual(['o.p']);
    expect(runError(patch)).toBe(errors[0][2]);
});

test('a number that tsc cannot follow is written in place', async () => {
    const errors = await errorsIn(
        'loop$1: $v.osc(1)\nconst { v } = { v: $v }\nconst n: number = 1\nconst p = v.src(n)',
    );
    expect(errors).toEqual([
        [
            2345,
            'n',
            '`$v.src` needs the number of a picture, 0 to 15, written in place, as in `$v.src(1)`',
        ],
    ]);
});

describe('runs and has no error', () => {
    test.each([
        '$v.setEndOfChainCb((mix) => mix.bloom().vignette())',
        '$v.setEndOfChainCb(() => $v.src(0))',
        '$v.setEndOfChainCb((mix) => { const a = mix.hue(0.1); return a.add($v.src(1)) })',
        'const f = (m) => m.hue(0.2)\n$v.setEndOfChainCb(f)',
        '$v.setEndOfChainCb($v.blur)',
        '$v.setMainOpacity(2)',
        "$v.setMainOpacity($sine('1hz').range(0, 1))",
        '$v.setMainOpacity($slider("Fade", 1, 0, 1))',
        'bass: $saw(1)\n$v.setMainOpacity(bass)',
        "show: $v.src(12, { edge: 'mirror' })",
        'const p = $v.src(1)\nshow: p.add($v.src(0))',
    ])('%s', async (statement) => {
        const patch = `back: $v.osc(1)\nloop$1: $v.osc(1)\n_off$12: $v.osc(1)\n${statement}`;
        expect(runError(patch)).toBeNull();
        expect(await errorsIn(patch)).toEqual([]);
    });
});

test('a slider of the main opacity gives its number back through a name', async () => {
    const { fixes } = await fixesAt(
        "const v = $v\nv.setMainOpacity($sl|ider('Fade', 0.5, 0, 1))",
    );
    const unwrap = fixes.find(({ kind }) => kind === 'unwrap')!;
    expect(await apply(unwrap)).toBe('const v = $v\nv.setMainOpacity(0.5)');
});
