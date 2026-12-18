import { describe, expect, test } from 'vitest';
import { setUpInlayHints } from './inlayHintHarness';
import { runRecords } from './runRecords';
import { refreshes } from './serverRequests';

const harness = setUpInlayHints();
const { editWhileAsking, hintsOf, open, replace, run, shown, type } = harness;

describe('the last run', () => {
    const voice = 'const voice = (s) => {\n    return $saw(s).amp($perc(s))\n}';
    const source = `${voice}\nout: voice($('c e g'))`;
    const hinted = source
        .replace('$saw(s)', '$saw(s‹._cv›)')
        .replace('$perc(s)', '$perc(s‹._trig›)');

    test('tells what the checker cannot, and its hints follow the code', async () => {
        const uri = open(source);
        expect(await shown(uri)).toBe(source);
        run(uri);
        expect(await shown(uri)).toBe(hinted);

        replace(uri, 'const voice', '// a voice\nconst voice');
        expect(await shown(uri)).toBe(`// a voice\n${hinted}`);
        replace(uri, '.amp(', '\n        .amp(');
        expect(await shown(uri)).toBe(
            `// a voice\n${hinted.replace('.amp(', '\n        .amp(')}`,
        );
        replace(uri, "'c e g'", "'a b'");
        expect(await shown(uri)).toContain('$perc(s‹._trig›)');
        harness.client.close(uri);
    });

    test('asks the editor to show hints again', () => {
        const uri = open(source);
        const before = refreshes(harness.client).length;
        run(uri);
        expect(refreshes(harness.client).slice(before)).toEqual([
            'workspace/inlayHint/refresh',
        ]);
        harness.client.close(uri);
    });

    test('goes when its patch closes, though the same text opens again', async () => {
        const uri = open(source);
        run(uri);
        harness.client.close(uri);
        harness.client.open(uri, source);
        expect(await shown(uri)).toBe(source);
        harness.client.close(uri);
    });

    test('is dropped where the value changes, and back with the next run', async () => {
        const uri = open(source);
        run(uri);
        await hintsOf(uri);
        replace(uri, '$perc(s)', '$perc(st)');
        expect(await shown(uri)).toBe(
            hinted.replace('$perc(s‹._trig›)', '$perc(st)'),
        );
        replace(uri, '$perc(st)', '$perc(s)');
        run(uri);
        expect(await shown(uri)).toBe(hinted);
        harness.client.close(uri);
    });

    test('is dropped where the value becomes another of the same length', async () => {
        const uri = open(source);
        run(uri);
        replace(uri, '$perc(s)', '$perc(t)');
        expect(await shown(uri)).toBe(
            hinted.replace('$perc(s‹._trig›)', '$perc(t)'),
        );
        harness.client.close(uri);
    });

    test.each([
        ['before it, once hints were shown', 's))', 'k', '$perc(ks)', true],
        ['before it, before any hints', 's))', 'k', '$perc(ks)', false],
        ['an object before it', 's))', 'k.', '$perc(k.s)', true],
        ['after it, once hints were shown', '))', 'k', '$perc(sk)', true],
        ['after it, before any hints', '))', 'k', '$perc(sk)', false],
    ])(
        'is dropped where typing makes the value longer: %s',
        async (_name, at, typed, longer, shownBefore) => {
            const uri = open(source);
            run(uri);
            if (shownBefore) {
                await hintsOf(uri);
            }
            type(uri, at, typed);
            expect(await shown(uri)).toBe(
                hinted.replace('$perc(s‹._trig›)', longer),
            );
            harness.client.close(uri);
        },
    );

    test('stands when the text changes while its hints are asked for', async () => {
        const uri = open(source);
        run(uri);
        await editWhileAsking(uri, () =>
            replace(uri, 'const voice', '// hi\nconst voice'),
        );
        expect(await shown(uri)).toBe(`// hi\n${hinted}`);
        harness.client.close(uri);
    });

    test('stands through text that does not parse', async () => {
        const uri = open(source);
        run(uri);
        type(uri, 'return', '`');
        await hintsOf(uri);
        replace(uri, '`', '');
        expect(await shown(uri)).toBe(hinted);
        harness.client.close(uri);
    });

    test('that ends after an edit still tells about the rest', async () => {
        const uri = open(source);
        const { version } = harness.client.document(uri);
        const records = runRecords(source, { uri, version });
        replace(uri, 'const voice', '\n\nconst voice');
        replace(uri, '$saw(s)', '$saw(220)');
        harness.client.server.updateRunRecords(records);
        expect(await shown(uri)).toBe(
            `\n\n${hinted.replace('$saw(s‹._cv›)', '$saw(220)')}`,
        );
        harness.client.close(uri);
    });

    test('tells on the first line, where V8 shifts columns', async () => {
        const uri = open("const f = (s) => $perc(s); out: f($('c'))");
        run(uri);
        expect(await shown(uri)).toBe(
            "const f = (s) => $perc(s‹._trig›); out: f($('c'))",
        );
        harness.client.close(uri);
    });

    test('tells nothing where the checker knows better', async () => {
        const uri = open("const seq = $('c')\nout: $perc(seq)");
        const { version } = harness.client.document(uri);
        const callAnchor = harness.client.document(uri).text.indexOf('$perc');
        harness.client.server.updateRunRecords({
            mono: [],
            outputs: [{ callAnchor, output: 'cv', slot: 'trigger' }],
            uri,
            version,
        });
        expect(await shown(uri)).toBe(
            "const seq = $('c')\nout: $perc(seq‹._trig›)",
        );
        harness.client.close(uri);
    });

    test('of a call that ran with two kinds of value names both', async () => {
        const uri = open(
            "const f = (s) => $adsr(s)\na: f($('c'))\nb: f($coinFlip($clock))",
        );
        run(uri);
        const hints = await hintsOf(uri);
        const [mixed] = hints.filter(({ position }) => position.line === 0);
        expect(mixed.label).toBe('._gate | ._heads');
        expect(mixed).not.toHaveProperty('textEdits');
        harness.client.close(uri);
    });

    test('of an array’s elements is a hint for the array', async () => {
        const uri = open("const f = (s) => $perc(s)\na: f([$('c'), $('e')])");
        run(uri);
        const hints = await hintsOf(uri);
        const [whole] = hints.filter(({ position }) => position.line === 0);
        expect(whole.label).toBe('._trig');
        expect(whole).not.toHaveProperty('textEdits');
        harness.client.close(uri);
    });
});

describe('folds through files', () => {
    /** What folds in `source`, before a run of it and after one. */
    async function folds(source: string): Promise<[string, string]> {
        const uri = open(source);
        const before = await shown(uri);
        run(uri);
        const after = await shown(uri);
        harness.client.close(uri);
        return [before, after];
    }

    test.each([
        `out$0m: $sampler('builtin/tables/mi/formants.wav', 5)`,
        `const k = $sampler('/kick.wav', 5)\nout$0m: k.lpf('c5')`,
        `out$0m: $c($sampler('/kick.wav', 5), $sampler('/snare.wav', 5))`,
    ])(
        'a fold through mono files alone is none once run: %s',
        async (source) => {
            const [before, after] = await folds(source);
            expect(before).toContain('.mono()›');
            expect(after).not.toContain('.mono()');
        },
    );

    test.each([
        `out$0m: $sampler('/stereo.wav', 5)`,
        `out$0m: $c($sampler('/kick.wav', 5), $sampler('/stereo.wav', 5))`,
        `const d = $deferred()\nout$0m: $sampler('/kick.wav', 5).add(d)\nconst _ = d.set(0)`,
    ])('a fold that may come from elsewhere stands: %s', async (source) => {
        const [before, after] = await folds(source);
        expect(before).toContain('.mono()›');
        expect(after).toBe(before);
    });

    test('the fold returns once the call reads differently', async () => {
        const uri = open(`out$0m: $sampler('/kick.wav', 5)`);
        run(uri);
        expect(await hintsOf(uri)).toEqual([]);
        replace(uri, 'out', '// a kick\nout');
        expect(await hintsOf(uri)).toEqual([]);
        replace(uri, 'kick.wav', 'pair.wav');
        expect((await hintsOf(uri)).map(({ label }) => label)).toEqual([
            '.mono()',
        ]);
        harness.client.close(uri);
    });

    test('a fold stays away when the text changes while hints are asked for', async () => {
        const uri = open(`out$0m: $sampler('/kick.wav', 5)\nb: $perc($('c'))`);
        run(uri);
        await editWhileAsking(uri, () => replace(uri, 'out', '// hi\nout'));
        expect(await shown(uri)).toBe(
            `// hi\nout$0m: $sampler('/kick.wav', 5)\nb: $perc($('c')‹._trig›)`,
        );
        harness.client.close(uri);
    });

    test.each([
        ['every run of it was', ['mono', 'mono'], '$sampler', true],
        ['one run of it was stereo', ['mono', 'stereo'], '$sampler', false],
        [
            'one run of it was stereo first',
            ['stereo', 'mono'],
            '$sampler',
            false,
        ],
        ['a run cannot tell', ['unknown'], '$sampler', false],
        ['it never ran', [], '$sampler', false],
        ['it built another module', ['mono'], '$grains', false],
    ] as const)(
        'a call is mono when every run of it was: %s',
        async (_name, channels, module, mono) => {
            const source = `out$0m: $sampler('/kick.wav', 5)`;
            const uri = open(source);
            harness.client.server.updateRunRecords({
                mono: channels.map((c) => ({
                    callAnchor: source.indexOf('$sampler'),
                    channels: c,
                    module,
                })),
                outputs: [],
                uri,
                version: 1,
            });
            expect(await hintsOf(uri)).toHaveLength(mono ? 0 : 1);
            harness.client.close(uri);
        },
    );
});
