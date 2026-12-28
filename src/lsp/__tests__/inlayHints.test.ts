import { describe, expect, test, vi } from 'vitest';
import { EVERYTHING } from './cursorText';
import { setUpInlayHints } from './inlayHintHarness';
import { applyEdits } from './lspTestHarness';

const harness = setUpInlayHints();
const { apiOf, hintsOf, open, shown, watchQuestions } = harness;

describe('before a run', () => {
    test.each([
        [
            'a sequencer shows the output each input takes',
            `const seq = $('c e g')\nout: $saw(seq‹._cv›).amp($perc(seq‹._trig›))`,
        ],
        [
            'a chain shows the hint after its receiver',
            `out: $('0*8')‹._trig›.perc()`,
        ],
        [
            'a chain through an optional call shows it there too',
            `const seq = $('0*8')\nseq‹._trig›?.perc()`,
        ],
        [
            'an array built in a loop',
            `const seqs = []\nfor (let i = 0; i < 5; i++) {\n    seqs.push($('c e g'))\n}\nout: $sine(seqs‹._cv›).amp($perc(seqs‹._trig›))`,
        ],
        [
            'a module',
            `const seq = $cycle($('c e g'))\nout: $adsr(seq‹._gate›, { attack: 1 })\nout2: $perc($clock‹._barTrigger›)`,
        ],
        [
            '$bars shows _freq into pitch/frequency inputs and _seconds into time inputs',
            `out: $saw($bars(1 / 4)‹._freq›).delay($bars(3 / 16)‹._seconds›)`,
        ],
        ['a live input', 'out: $adsr($midiCV()‹._gate›)'],
        [
            'a named output shows no hint',
            `const seq = $('c e g')\nout: $saw(seq‹._cv›).amp($perc(seq._gate))`,
        ],
        [
            'an inline binding shows it after its value',
            'lead: $sine(seq := $`c e g`‹._cv›).amp($perc(seq‹._trig›))',
        ],
        [
            'an inline binding in parentheses',
            "lead: $sine((seq := ($('c')))‹._cv›).amp($perc(seq‹._trig›))",
        ],
        [
            'a value that ends in an inline binding',
            "const on: boolean = true\nout: $perc(on ? $('c') : seq := $('e')‹._trig›)",
        ],
        [
            'a value with a comment in it',
            "out: $perc(/* a */ $(/* b */ 'c') /* c */.slow(2)‹._trig› /* d */)",
        ],
        [
            'a track that is in a reference cycle',
            "a: $('c e')‹._cv›.amp(b)\nb: a.amp($perc($('c')‹._trig›))",
        ],
        ['a track’s own value', "out: $('c e g')‹._cv›"],
        [
            'a function of the patch’s own, named after a module',
            'const $perc = (s: Pattern) => s\n$perc($`c`)',
        ],
        [
            'a stereo value into an input that folds',
            `const pair = $stereo($saw('c3'), $saw('g3'))\nout: $enosc(pair‹.mono()›)._all`,
        ],
        [
            'a stereo root that folds through an output',
            `const pair = $stereo('c3', 'g3')\nout$0m: $coinFlip(pair)‹._heads.mono()›`,
        ],
        [
            'every lane with a byte order mark and a half emoji before it',
            '﻿// \uD83D\nout: $perc($`c e`‹._trig›)',
        ],
    ])('%s', async (_name, hinted) => {
        const uri = open(hinted.replace(/‹[^›]*›/g, ''));
        expect(await shown(uri)).toBe(hinted);
        harness.client.close(uri);
    });

    test('every kind of pattern is hinted as the sequencer it plays through', async () => {
        const hinted = [
            `$('0 2').scale('c(maj)')`,
            `$('0 2').scale('c(maj)').trans('1')`,
            `$('c e').trans('7')`,
            `$('c e').shift(1)`,
            `$arrange([2, $('c')], [1, $('e')])`,
            `$('c e').fast(2)`,
            `$('c e').slow(2)`,
            `$('c e').struct('x ~ x x')`,
            `$('c').beat('0,7', 16)`,
            `$('c e').glide(0.1)`,
        ]
            .map((pattern, i) => `out${i}: $perc(${pattern}‹._trig›)`)
            .join('\n');
        const uri = open(hinted.replace(/‹[^›]*›/g, ''));
        expect(await shown(uri)).toBe(hinted);
        harness.client.close(uri);
    });

    test('hints show in a statement that does not parse yet', async () => {
        const seq = "const seq = $('c e')\n";
        const uri = open(`${seq}a: $perc(seq)\nb: $saw(seq).amp($perc(seq)`);
        expect(await shown(uri)).toContain(`${seq}a: $perc(seq‹._trig›)`);
        harness.client.close(uri);
    });

    test('only the asked range is hinted', async () => {
        const line = "$perc($('c'))";
        const uri = open([line, line, line].join('\n'));
        const range = {
            end: { character: line.length, line: 1 },
            start: { character: 0, line: 1 },
        };
        expect(await shown(uri, range)).toBe(
            [line, "$perc($('c')‹._trig›)", line].join('\n'),
        );
        harness.client.close(uri);
    });

    test('accepting a hint writes it into the code', async () => {
        const uri = open(
            "const seq = $('c e')\nconst pair = $stereo(0, 1)\nout: $perc(seq)\nout2: $enosc(pair)._all",
        );
        const hints = await hintsOf(uri);
        expect(hints.map(({ tooltip }) => tooltip)).toEqual([
            undefined,
            'Folds a stereo signal to mono here',
        ]);
        const accepted = applyEdits(
            harness.client.document(uri).text,
            hints.flatMap(({ textEdits }) => textEdits ?? []),
        );
        expect(accepted).toContain('out: $perc(seq._trig)');
        expect(accepted).toContain('out2: $enosc(pair.mono())._all');
        harness.client.change(uri, accepted, 2);
        expect(await harness.client.diagnostics(uri)).toEqual([]);
        expect(await hintsOf(uri)).toEqual([]);
        harness.client.close(uri);
    });

    test('a hint that cannot be written after its value is not offered', async () => {
        const uri = open("$perc(seq := $('c'))\n$perc(0, { seq: 1 })");
        const [hint] = await hintsOf(uri);
        expect(hint).toMatchObject({ label: '._trig' });
        expect(hint).not.toHaveProperty('textEdits');
        harness.client.close(uri);
    });
});

describe('cost', () => {
    /** A patch of `lines` lines, with two hints in every three. */
    const patch = (lines: number) =>
        Array.from(
            { length: lines / 3 },
            (_, i) =>
                `const seq${i} = $cycle($\`c e g${i % 5}\`)\n` +
                `const env${i} = $adsr(seq${i}, { attack: 1 })\n` +
                `t${i}: $saw(seq${i}).lpf('c5').amp(env${i})`,
        ).join('\n');

    test.each([51, 300])(
        'hints for %d lines take a fixed number of questions, in few batches',
        async (lines) => {
            const uri = open(patch(lines));
            const api = await apiOf(uri);
            const questions = vi.spyOn(api, 'apiRequest');
            const batches = vi.spyOn(api, 'sendRequestWithTiming');
            const hints = await hintsOf(uri);
            expect(hints).toHaveLength((lines / 3) * 3);
            expect(questions.mock.calls.length).toBeLessThanOrEqual(30);
            expect(batches.mock.calls.length).toBeLessThanOrEqual(10);
            questions.mockRestore();
            batches.mockRestore();
            harness.client.close(uri);
        },
    );

    test('a patch with nothing to ask about asks nothing', async () => {
        const uri = open("out: 'c3'");
        const api = await apiOf(uri);
        const questions = vi.spyOn(api, 'apiRequest');
        expect(await hintsOf(uri)).toEqual([]);
        expect(questions).not.toHaveBeenCalled();
        questions.mockRestore();
        harness.client.close(uri);
    });

    test('a cancelled request asks nothing more', async () => {
        const uri = open(patch(300));
        const api = await apiOf(uri);
        const asked: string[] = [];
        let cancel = () => {};
        const questions = watchQuestions(api, (method) => {
            asked.push(method);
            if (method === 'getTypeAtLocations') {
                cancel();
            }
        });
        const { id, result } = harness.client.start('textDocument/inlayHint', {
            range: EVERYTHING,
            textDocument: { uri },
        });
        cancel = () => harness.client.cancel(id);
        await expect(result).rejects.toMatchObject({ code: -32800 });
        // The request lets its snapshot go when it ends. One more question
        // is answered after any it had yet to ask.
        await vi.waitFor(() => expect(asked).toContain('release'));
        await harness.client.request('textDocument/hover', {
            position: { character: 0, line: 0 },
            textDocument: { uri },
        });
        const types = asked.indexOf('getTypeAtLocations');
        expect(types).toBeGreaterThan(-1);
        expect(asked.slice(types + 1).filter((m) => m !== 'release')).toEqual(
            [],
        );
        questions.mockRestore();
        harness.client.close(uri);
    });
});
