/**
 * The generated DSL lib types chain modules and `.wet` on outputs and
 * collections, checked the way the editor checks a patch.
 */

import { expect, test } from 'vitest';
import { setUpDiagnostics } from '../../../lsp/__tests__/diagnosticsHarness';

const { errorsIn } = setUpDiagnostics();

/** `lines` as a patch, each `out:` a track of its own. */
const patch = (...lines: string[]): string =>
    lines.map((line, i) => line.replace(/^out:/, `out${i}:`)).join('\n');

test('chain modules and .wet type on outputs, collections and named outputs', async () => {
    expect(
        await errorsIn(
            patch(
                `out: $saw('c3').lpf('800hz', 2).wet(2.5)`,
                `out: $c($sine('c3'), $sine('e3')).plate({ decay: 2 }).wet()`,
                `out: $saw('c3').mi.chorus({ amount: 2 }).wet(1)`,
                `out: $saw('c3').xover()._low.lpf('200hz').wet(2)`,
                `out: $saw('c3').xover().wet(2)`,
                `out: $saw('c3').delay(0.25, { feedback: 2 }).wet(2)`,
                `out: $saw($spread(0, 5, 3)).setLanes(2, { mode: 'average' })`,
                `out: $saw('c3').addHz(2).mulHz(1.5)`,
                `pic: $v.osc(8).hsv().kaleid(5).wet(0.5)`,
            ),
        ),
    ).toEqual([]);
});

test('a chained multi-output module keeps its outputs', async () => {
    expect(await errorsIn(`out: $clock.tr808.hiHat()._open`)).toEqual([]);
    expect(await errorsIn(`$clock.tr808.hiHat()._notThere`)).toHaveLength(1);
});

test('a pattern types as the module that plays it', async () => {
    expect(
        await errorsIn(
            patch(
                `const seq = $('c3 e3 g3')`,
                `out: $saw(seq).amp($perc(seq._trig)).lpf(seq.range(-1, 1, 'c4', 'c6'))`,
                `out: seq.fast(2).glide(0.1).saw()`,
                `seq[0].scope()`,
                `out: $('0 2 4').scale('c(maj)').trans.squeeze('0 7').add(1)`,
                `out: $arrange([2, seq], [1, seq.slow(2)]).mul(2)`,
                `out: seq.struct('x ~ x x')`,
            ),
        ),
    ).toEqual([]);
    // What `.scope()` returns is still the pattern; a lane or a slice is the
    // sequencer's signal, which has no pattern methods.
    expect(await errorsIn(`$('c3').scope().fast(2)`)).toEqual([]);
    expect(await errorsIn(`$('c3')[0].glide(0.1)`)).toHaveLength(1);
});

test('a scale pattern keeps .trans through every pattern method', async () => {
    expect(
        await errorsIn(
            patch(
                `const s = $('0 2 4').scale('c(maj)')`,
                `out: s.trans('1').fast(2).trans('2').saw()`,
                `out: s.slow(2).struct('x ~ x').beat('0,3', 8).glide(0.1).trans.squeeze('0 7')`,
                `out: s.trans('1').scale('d(min)').trans('1')`,
                `out: $arrange([2, s], [2, $('0 1').scale('a(min)')]).trans('<0 1>')`,
                `out: $arrange([1, $('0')], [1, $('c4')]).scale('c(maj)').trans('1').fast(2).trans('1')`,
            ),
        ),
    ).toEqual([]);
    expect(await errorsIn(`$.s('0', 'c(maj)')`)).toHaveLength(1);
});

test('pattern methods take patterns', async () => {
    expect(
        await errorsIn(
            patch(
                `const n = $('1 2').fast(2)`,
                `const drums = $('bd sd').kit()`,
                `out: $('c4').fast(n).slow(n).beat(n, n).glide(n)`,
                `out: $('c4').struct(n).struct(drums).trans(n).trans.mix(n)`,
                `out: $('c4').shift(n).shift(-1).shift.squeeze('0 1').fast(2).saw()`,
                `out: $tr909.snare(drums.struct(n).fast(n).slow(n).beat(n, n).k.sd)`,
            ),
        ),
    ).toEqual([]);
    expect(await errorsIn(`$('c4').struct($sine('c4'))`)).toHaveLength(1);
    expect(await errorsIn(`$('c4').fast($('bd').kit())`)).toHaveLength(1);
    expect(await errorsIn(`$('c4').shift($sine('1hz'))`)).toHaveLength(1);
});

test('a plain pattern takes .trans and still plays', async () => {
    expect(await errorsIn(`out: $('c4').trans('1').saw()`)).toEqual([]);
});

test('a plain pattern takes .trans.squeeze after .fast', async () => {
    expect(
        await errorsIn(`out: $('c4').fast(2).trans.squeeze('0 7').saw()`),
    ).toEqual([]);
});

test('.trans before .scale keeps .scale', async () => {
    expect(
        await errorsIn(`out: $('0 2').trans('1').scale('c(maj)').saw()`),
    ).toEqual([]);
});

test('an arrangement mixing plain and scale patterns takes .trans', async () => {
    expect(
        await errorsIn(
            `out: $arrange([1, $('c4')], [1, $('0').scale('c(maj)')]).trans('7').saw()`,
        ),
    ).toEqual([]);
});

test('a name that is no module or method is an error', async () => {
    expect(await errorsIn(`out: $saw('c3').notAModule()`)).toHaveLength(1);
});

test('a two-argument .range() needs a signal the engine gives a range', async () => {
    const lfo = `const lfo = $sine('1hz').range(0, 2)`;
    const un = `const un = $saw('c3').lpf('100hz')`;
    expect(
        await errorsIn(
            patch(
                lfo,
                `lfo.erratic(2).range(0, 1)`,
                `lfo.erratic(2, { mode: 'clamp' }).range(0, 1)`,
                `lfo.erratic(2, { mode: 'blend', sparse: true }).range(0, 1)`,
                `$erratic(lfo, 2).range(0, 1)`,
                `lfo.add(1).div(2).round().range(-5, 5)`,
                `$clamp(lfo, { min: 0 }).range(0, 1)`,
                `$signal(3, { min: 0, max: 10 }).range(0, 1)`,
            ),
        ),
    ).toEqual([]);
    for (const unranged of [
        `lfo.erratic(2, { mode: 'shift' }).range(0, 1)`,
        `un.erratic(2).range(0, 1)`,
        `un.erratic(2, { mode: 'clamp' }).range(0, 1)`,
        `$erratic(un, 2).range(0, 1)`,
        `$erratic($c('c3'), 2).range(0, 1)`,
        `$clamp(un, { min: 0 }).range(0, 1)`,
        `$clamp(un).range(0, 1)`,
        `$signal(3).range(0, 1)`,
        `$r(un)`,
        `lfo.div(lfo).range(0, 1)`,
    ]) {
        expect(await errorsIn(patch(lfo, un, unranged)), unranged).toHaveLength(
            1,
        );
    }
});

test('a call whose config holds a required param needs that config', async () => {
    expect(await errorsIn(`$midiCC()`)).toHaveLength(1);
    expect(await errorsIn(`$midiCC({ cc: 1 })`)).toEqual([]);
});

test('a kit types its lanes by symbol', async () => {
    expect(
        await errorsIn(
            patch(
                `const drums = $('bd sd ch').kit(['bd', 'sd', 'ch'])`,
                `out: $tr909.kick(drums.k.bd).amp(drums.k.bd._velocity)`,
                `out: $perc(drums.k.sd._trig)`,
                `out: $tr909.snare(drums.fast(2).struct('x x').k.sd)`,
                `out: $tr909.kick($cycle(drums).k.bd)`,
                `out: $tr909.kick(drums.ribbon(0, 2).k.ch)`,
                `out: $tr909.snare(drums.k.sd.fast(2).struct(drums.k.bd))`,
                `out: $('c2').struct(drums.k.bd).saw().amp($perc(drums.k.bd))`,
                `out: $tr909.kick($cycle(drums.k.bd))`,
                `out: $arrange([1, drums.k.bd], [1, drums.k.bd.fast(2)])`,
                `const hits = [drums.k.bd]`,
                `hits.push(drums.k.sd, drums.k.ch.fast(2))`,
                `let hit = drums.k.bd`,
                `hit = drums.k.sd`,
                `hit = hit.struct('x x')`,
                `const tap = (h = drums.k.bd) => $perc(h)`,
                `out: tap(drums.k.sd)`,
                `out: $c(drums.k.bd, drums.k.sd.range(0, 1, 0, 5))`,
                `out: $tr909.kick($('bd').kit().k.ht)`,
                `out: $tr909.kick($arrange([1, drums], [1, drums.slow(2)]).k.sd)`,
                `out: $saw(drums[0]).mul(drums)`,
            ),
        ),
    ).toEqual([]);
    for (const line of [
        `$('bd').kit(['bd']).k.sd`,
        `$('bd').kit().k.tom`,
        `$('c4').k`,
        `$('bd').kit()[0].k`,
        `$('bd').kit().scale('c(maj)')`,
        `$('bd').kit().trans('1')`,
        `$('bd').kit().shift(1)`,
        `$('bd').kit().k.bd.scale('c(maj)')`,
        `$('bd').kit().k.bd.k.sd`,
        `$('bd').kit().cycle().k.bd.fast(2)`,
        `$('bd').kit().cycle().k.bd.range(0, 1)`,
        `$('bd').kit().glide(0.1)`,
        `$('bd').kit().kit()`,
    ]) {
        expect(await errorsIn(line), line).toHaveLength(1);
    }
});
