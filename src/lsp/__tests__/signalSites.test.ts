/** Signal sites of patches, as the server's checker tells them. */

import { describe, expect, test } from 'vitest';
import { siteOfRecord } from '../signalSites/runResults';
import { runRecords } from './runRecords';
import { collect, hints } from './signalSiteHarness';
import { startClient } from './sharedClient';

startClient();

describe('static resolution', () => {
    test('a binding is no place to write an output', async () => {
        const [site] = await collect("$sine(seq := $('c e')).amp($perc(seq))");
        expect(site).toMatchObject({ end: 21, insertable: false, start: 6 });
    });

    test('a cycle resolves as argument, chain receiver and method receiver', async () => {
        expect(
            await hints(
                `const cyc = $('0*8')\ncyc.perc()\n$adsr(cyc)\ncyc.amp(2)`,
            ),
        ).toEqual(['cyc‹trig›', '$adsr(cyc‹gate›', 'cyc‹cv›']);
    });

    test('a scope reads no output of its receiver', async () => {
        expect(await hints('$perc($`0`.scope())\n$`c e`.scope()')).toEqual([
            '$`0`.scope()‹trig›',
        ]);
    });

    test.each([
        ['a sound', '$saw(1)', ["$('c e')‹cv›"]],
        ['a picture', '$v.osc(4)', []],
        ["a picture track's name", 'back', []],
        ['what may be either', 'either', []],
    ])('a chain on %s calls a module only on a sound', async (_, on, seen) => {
        const before =
            'back: $v.osc(4)\ndeclare const either: Collection | VideoSignal\n';
        const found = await hints(`${before}${on}.fold($('c e'))`);
        expect(found.map((hint) => hint.slice(-12))).toEqual(seen);
    });

    test('the clock resolves by input', async () => {
        expect(
            await hints(`$perc($clock)\n$adsr($clock)\n$saw($clock)`),
        ).toEqual([
            '$perc($clock‹barTrigger›',
            '$adsr($clock‹barTrigger›',
            '$saw($clock‹playhead›',
        ]);
    });

    test('array literal elements resolve one by one', async () => {
        expect(
            await hints(`const a = $('c')\nconst b = $('e')\n$perc([a, b])`),
        ).toEqual(['$perc([a‹trig›', '$perc([a, b‹trig›']);
    });

    test('a config-object input resolves by its own type', async () => {
        expect(
            await hints(`const seq = $('c e')\n$saw('c', { restart: seq })`),
        ).toEqual(['restart: seq‹trig›']);
    });

    test('options under a cast resolve as bare ones do', async () => {
        expect(
            await hints(
                `const seq = $('c e')\n$saw('c', { restart: seq } as any)`,
            ),
        ).toEqual(['restart: seq‹trig›']);
    });

    test('a chain method argument reads cv', async () => {
        expect(
            await hints(`const seq = $('0 2 5')\n$sine('c').amp(seq)`),
        ).toEqual(["'c').amp(seq‹cv›"]);
    });

    test('a lane of a root resolves per input', async () => {
        expect(
            await hints(
                `const seq = $('c e')\n$saw(seq[0]).amp($perc(seq[0]))`,
            ),
        ).toEqual(['$saw(seq[0]‹cv›', '$perc(seq[0]‹trig›']);
    });

    test('named outputs, plain signals and pattern params get no site', async () => {
        expect(
            await hints(
                `const seq = $('c e g')\nout: $saw(seq._cv).amp($perc(seq._trig))\n$sine('c').amp(2)\n$cycle($('c'))`,
            ),
        ).toEqual([]);
    });

    test('a signal group resolves the values inside it', async () => {
        expect(
            await hints(`const seq = $('c e')\n$perc($g1([seq, seq]))`),
        ).toEqual(['erc($g1([seq‹trig›', 'g1([seq, seq‹trig›']);
    });

    test('a mix amount reads cv', async () => {
        expect(
            await hints(
                `const seq = $('1 2')\n$sine('c').lpf('c').wet(seq)\n$sine('c').pipeMix((x) => x, seq)`,
            ),
        ).toEqual([
            "c').lpf('c')‹12db›",
            "'c').wet(seq‹cv›",
            'x) => x, seq‹cv›',
        ]);
    });

    test('a chain method option resolves by its own class', async () => {
        expect(
            await hints(
                `const seq = $('c e')\nout: $sine('c').erratic(1, { trigger: seq, speed: seq }).track({ gain: seq })`,
            ),
        ).toEqual([
            'trigger: seq‹trig›',
            ', speed: seq‹cv›',
            '({ gain: seq‹cv›',
        ]);
    });

    test('$delay resolves its signals as a call and as a chain', async () => {
        expect(
            await hints(
                `const seq = $('1 2')\n$delay(seq, seq, { feedback: seq })\n$sine('c').delay(seq)`,
            ),
        ).toEqual([
            '$delay(seq‹cv›',
            'lay(seq, seq‹cv›',
            'eedback: seq‹cv›',
            "').delay(seq‹cv›",
        ]);
    });

    test('$super resolves its signals as a call and as a chain', async () => {
        expect(
            await hints(
                `const seq = $('1 2')\n$super(seq, (f) => $saw(f), { width: seq })\nseq.super((f) => $saw(f), { detune: seq })`,
            ),
        ).toEqual([
            '$super(seq‹cv›',
            'f) => $saw(f‹output›',
            '{ width: seq‹cv›',
            'seq‹cv›',
            'f) => $saw(f‹output›',
            ' detune: seq‹cv›',
        ]);
    });

    test('only a chain method reads its receiver', async () => {
        expect(
            await hints(`const seq = $('c e')\nseq.length\nseq.toString()`),
        ).toEqual([]);
    });

    test('only a value a member can follow is insertable', async () => {
        const sites = await collect(
            `const seq = $('c e')\nconst seqs = [seq, seq]\n$perc(seq)\n$perc(seqs)\n$perc(true ? seq : seq)\n$perc((seq))`,
        );
        expect(sites.map((site) => site.insertable)).toEqual([
            true,
            false,
            false,
            true,
        ]);
    });

    test('a tagged $ template is insertable', async () => {
        const sites = await collect('$perc($`c e`)');
        expect(sites.map((site) => site.insertable)).toEqual([true]);
    });

    test('a shorthand property is not insertable', async () => {
        const sites = await collect(
            `const trigger = $('c e')\n$perc(0, { trigger })`,
        );
        expect(sites.map((site) => site.insertable)).toEqual([false]);
    });

    test('a slice or chunk of a root resolves per input', async () => {
        expect(
            await hints(
                `const seq = $('c e')\n$perc(seq.slice(0, 1))\n$saw(seq.chunk(1))`,
            ),
        ).toEqual(['.slice(0, 1)‹trig›', 'seq.chunk(1)‹cv›']);
    });

    test('arguments after a spread are not placed', async () => {
        expect(
            await hints(
                `const seq = $('c e')\n$saw(...[seq], { restart: seq })`,
            ),
        ).toEqual([]);
    });

    test('a name shared with Object.prototype is not a root or a module', async () => {
        expect(
            await hints(
                `const seq = $('c e')\n$perc(seq.toString)\nfunction valueOf() {}\nvalueOf[0]\ntoString(seq)`,
            ),
        ).toEqual([]);
    });

    test('.cycle() resolves its config inputs just like $cycle()', async () => {
        const setup =
            'const g = $groove({ timing: [0, 0.3], grid: 8 })\nconst pat = $`c4 e4`\n';
        const asMethod = await hints(
            `${setup}out: $saw(pat.cycle({ groove: g, playhead: $clock, velocity: g }))`,
        );
        const asCall = await hints(
            `${setup}out: $saw($cycle(pat, { groove: g, playhead: $clock, velocity: g }))`,
        );
        const outputsOf = (list: string[]) =>
            list.map((h) => h.slice(h.indexOf('‹')));
        expect(outputsOf(asMethod)).toEqual([
            '‹offset›',
            '‹playhead›',
            '‹offset›',
            '‹cv›',
        ]);
        expect(outputsOf(asMethod)).toEqual(outputsOf(asCall));
    });

    test('KitPattern and KitOutputs resolve outputs per input', async () => {
        const setup = 'const drums = $`bd sd`.kit()\n';
        expect(
            await hints(
                `${setup}a: $tr808.kick(drums)\nb: $tr808.kick(drums.cycle())\nc: $tr808.kick($cycle(drums))\nd: $tr808.kick(drums.cycle().k.bd)`,
            ),
        ).toEqual([
            '8.kick(drums‹trig›',
            'rums.cycle()‹trig›',
            'cycle(drums)‹trig›',
            'cycle().k.bd‹trig›',
        ]);
    });

    test('an untyped value is left for the runtime', async () => {
        expect(
            await hints(
                `function voice(s) {\n    return $saw(s).amp($perc(s))\n}`,
            ),
        ).toEqual(['eturn $saw(s‹?›', '.amp($perc(s‹?›']);
    });
});

describe('agreement with the runtime', () => {
    const sources = [
        `const seq = $('c e g')\nout: $saw(seq).amp($perc(seq))`,
        `out: $saw($('c e g')).amp($perc($('c*4')))`,
        `const cyc = $('0*8')\nout: cyc.perc()\nout2: $adsr(cyc)\nout3: cyc.amp(2)`,
        `out: $('0*8').adsr()`,
        `const seqs = Array.from({ length: 3 }, () => $('c e g'))\nout: $sine(seqs).amp($perc(seqs))`,
        `const a = $('c')\nconst b = $('e')\nout: $perc([a, b])`,
        `const seq = $('c e')\nout: $saw(seq, { restart: seq })`,
        `const voice = (s) => {\n    return $saw(s).amp($perc(s))\n}\nout: voice($('c e g'))`,
        `out: $perc($clock)\nout2: $tr808.kick($clock)`,
        `const seq = $('c e').pianoroll()\nout: $saw(seq).amp($perc($('c e').pianoroll()))`,
        `const seq = $('c e').scope().fast(2)\nout: $saw(seq).amp($perc(seq.scope()))`,
        `const seq = $('c e')\nout: seq\nout2: $sine('c').amp(seq)`,
        'out: $perc($`0`.scope())\nconst f = (s) => {\n    return $adsr(s.scope())\n}\nconst _ = f($`0 1`)',
        `out: $sine('c').lpf($('c5 c6'))`,
        `const seq = $('c e')\nout: $saw($g1([seq, seq]), { restart: $g2(seq) })`,
        `const f = (s, m) => {\n    return s.xover().wet(m)\n}\nconst _ = f($clock, $('1 2'))`,
        `const f = (m) => {\n    return $sine('c').pipeMix((x) => x.lpf('c'), m)\n}\nout: f($('1 2'))`,
        `const f = (s) => {\n    return $sine('c').range(s, s)\n}\nout: f($('0 1'))`,
        `const f = (s) => {\n    return $sine('c').amp($g1([s, s]))\n}\nout: f($('0 1'))`,
        `const f = (s) => {\n    return $mix([[s, 2.5]]).amp($step([s, 'c'], s))\n}\nout: f($('0 1'))`,
        `const f = (s) => {\n    return $quantizer($sine('c'), s)\n}\nout: f($('c, e, g'))`,
        `const f = (s) => {\n    return $sine('c').erratic(1, { trigger: s, speed: s })\n}\nout: f($('0 1')).track({ gain: $('1 2') })`,
        `const f = (s) => {\n    return $delay(s, s, { feedback: s, feedbackCb: (m) => m.lpf(s) })\n}\nconst _ = f($('0 1'))`,
        `const f = (s) => {\n    return $sine('c').delay(s).wet(s)\n}\nconst _ = f($('0 1'))`,
        `const seq = $('[c,e] [g,b]')\nout: $perc(seq.slice(1))\nout2: $saw(seq.chunk(1)).amp($perc(seq[1]))\nout3: seq.slice(1).perc()`,
        'lead: $sine(seq := $`c e g`).amp($perc(seq))',
        "out: $saw(seq := $('c e')).amp($perc(seq))\nout2: $sine(n: Pattern := $('g')).lpf(n)",
        "const f = (s) => {\n    return $saw(v := s).amp($perc(v))\n}\nout: f($('c e'))",
        'const g = $groove({ timing: [0, 0.3], grid: 8 })\nout: $saw($`c4 e4`.cycle({ groove: g, playhead: $clock }))',
        'const drums = $`bd sd`.kit()\nout: $tr808.kick(drums.cycle().k.bd)',
    ];

    test.each(sources)('%s', async (source) => {
        const sites = await collect(source);
        const { outputs } = runRecords(source);
        expect(outputs.length).toBeGreaterThan(0);
        for (const record of outputs) {
            const site = siteOfRecord(sites, {
                anchor: record.callAnchor,
                slot: record.slot,
            });
            expect(site, JSON.stringify(record)).toBeDefined();
            if (site!.output !== null) {
                expect(site!.output, JSON.stringify(record)).toBe(
                    record.output,
                );
            }
        }
        // Every site is either resolved statically or filled by a record.
        for (const site of sites.filter((s) => s.output === null)) {
            expect(
                outputs.some(
                    (r) =>
                        siteOfRecord(sites, {
                            anchor: r.callAnchor,
                            slot: r.slot,
                        }) === site,
                ),
                JSON.stringify(site),
            ).toBe(true);
        }
    });
});
