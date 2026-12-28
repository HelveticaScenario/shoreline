import { describe, expect, test } from 'vitest';

import { validatePatchGraph } from '@modular/core';

import { execPatch, findModules } from '../../__tests__/patchQueries';
import { patternPayload } from '../../patterns';
import { $, $arrange, MiniParseError, type MiniAST } from '../index';
import { DEFAULT_KIT } from '../kit';

/** A kit as a patch reads it, with its lanes by symbol. */
type KitHandle = { readonly k: Record<string, object> };

/** Every atom of `ast`, in source order. */
function atoms(ast: unknown): unknown[] {
    if (Array.isArray(ast)) return ast.flatMap(atoms);
    if (typeof ast !== 'object' || ast === null) return [];
    if ('Pure' in ast) {
        const { node } = (ast as { Pure: { node: unknown } }).Pure;
        return typeof node === 'number' ? [] : [node];
    }
    return Object.values(ast).flatMap(atoms);
}

/** The atoms of the value source a kit wraps. */
function kitAtoms(kit: unknown): unknown[] {
    const payload = patternPayload(kit) as {
        __kind: string;
        pattern: { ast: MiniAST };
    };
    expect(payload.__kind).toBe('KitPattern');
    return atoms(payload.pattern.ast);
}

describe('.kit', () => {
    test('resolves each word to its symbol’s lane', () => {
        expect(kitAtoms($('bd sd [bd ch]').kit(['bd', 'sd', 'ch']))).toEqual([
            { Kit: 0 },
            { Kit: 1 },
            { Kit: 0 },
            { Kit: 2 },
        ]);
    });

    test('.kit() with no symbols plays bd sd ch oh cp rs lt ht', () => {
        expect(DEFAULT_KIT).toEqual([
            'bd',
            'sd',
            'ch',
            'oh',
            'cp',
            'rs',
            'lt',
            'ht',
        ]);
        expect(kitAtoms($('ht lt bd').kit())).toEqual([
            { Kit: 7 },
            { Kit: 6 },
            { Kit: 0 },
        ]);
    });

    test('matches symbols that read as notes or the structure marker', () => {
        expect(
            kitAtoms($('x cb a tom1').kit(['a', 'cb', 'x', 'tom1'])),
        ).toEqual([{ Kit: 2 }, { Kit: 1 }, { Kit: 0 }, { Kit: 3 }]);
    });

    test('keeps velocities, rests and modifier arguments', () => {
        const kit = $("bd'3(3,8) - sd*2").kit(['bd', 'sd']);
        expect(kitAtoms(kit)).toEqual([{ Kit: 0 }, { Kit: 1 }]);
    });

    test('resolves the values of the methods it wraps, not their arguments', () => {
        const kit = patternPayload(
            $('bd sd').fast('2 1').struct('x x x').kit(['bd', 'sd']),
        ) as unknown as {
            pattern: {
                bool_pattern: { ast: MiniAST };
                pattern: {
                    factor: { ast: MiniAST };
                    pattern: { ast: MiniAST };
                };
            };
        };
        expect(atoms(kit.pattern.pattern.pattern.ast)).toEqual([
            { Kit: 0 },
            { Kit: 1 },
        ]);
        expect(atoms(kit.pattern.pattern.factor.ast)).toEqual([
            { Number: 2 },
            { Number: 1 },
        ]);
        expect(atoms(kit.pattern.bool_pattern.ast)).toEqual([
            'Truthy',
            'Truthy',
            'Truthy',
        ]);
    });

    test('resolves each $arrange section', () => {
        const arranged = patternPayload(
            $arrange([1, $('bd sd')], [1, $('sd sd')]).kit(['bd', 'sd']),
        ) as unknown as {
            pattern: { sections: Array<{ pattern: { ast: MiniAST } }> };
        };
        expect(
            arranged.pattern.sections.map((s) => atoms(s.pattern.ast)),
        ).toEqual([
            [{ Kit: 0 }, { Kit: 1 }],
            [{ Kit: 1 }, { Kit: 1 }],
        ]);
    });

    test('refuses a word outside the kit, and values that are not words', () => {
        expect(() => $('bd tom').kit(['bd', 'sd'])).toThrow(
            /`tom` isn't in the kit: bd sd/,
        );
        expect(() => $('bd 3').kit(['bd'])).toThrow(
            /a kit plays its symbols \(bd\), not `3`/,
        );
        expect(() => $('c3:M7').kit(['bd'])).toThrow(MiniParseError);
    });

    test('checks its symbols', () => {
        expect(() => $('bd').kit([])).toThrow(/1 to 16 symbols/);
        expect(() => $('bd').kit(['bd', 'bd'])).toThrow(/given twice/);
        expect(() => $('bd').kit(['bd', '2x'])).toThrow(/letter then letters/);
        expect(() =>
            $('bd').kit(Array.from({ length: 17 }, (_, i) => `s${i}`)),
        ).toThrow(/1 to 16 symbols/);
    });

    test('a kit has no pitch', () => {
        const kit = $('bd sd').kit(['bd', 'sd']);
        expect(() => kit.scale('c(major)')).toThrow(/no pitch for .scale/);
        expect(() => kit.trans('1')).toThrow(/no pitch for .trans/);
        expect(() => kit.shift(1)).toThrow(/no pitch for .shift/);
        expect(() => kit.glide(0.1)).toThrow(/no pitch for .glide/);
        expect(() => kit.fast(2).glide(0.1)).toThrow(/no pitch for .glide/);
        expect(() => kit.kit(['bd', 'sd'])).toThrow(/already a kit/);
        expect(() => $('bd').scale('c(major)').kit(['bd'])).toThrow(
            /a kit has no pitch/,
        );
    });

    test('keeps the .playhead and .ribbon of the pattern it wraps', () => {
        const patch = execPatch(
            `out: $("bd sd").ribbon(1, 1).kit(['bd', 'sd'])`,
        );
        const [cycle] = findModules(patch, '$cycle');
        expect(cycle.params.ribbon).toEqual([1, 1]);
    });

    test('$arrange plays one kit in every section, or none', () => {
        expect(() =>
            $arrange([1, $('bd').kit()], [1, undefined as never]),
        ).toThrow(/section 1: pattern must be/);
        expect(() => $arrange([1, $('bd').kit(['bd'])], [1, $('c4')])).toThrow(
            /same kit, or none/,
        );
        expect(() =>
            $arrange([1, $('bd').kit(['bd'])], [1, $('bd').kit(['bd', 'sd'])]),
        ).toThrow(/same kit, or none/);
    });
});

describe('a kit in a pattern', () => {
    test('reads each symbol’s lane by name through .k', () => {
        execPatch(`
            const d = $("bd sd ch").kit(['bd', 'sd', 'ch'])
            out: (() => {
                if (Object.keys(d.k).join() !== 'bd,sd,ch') throw new Error('order')
                if (d.k.ch !== d.k.ch) throw new Error('one lane each')
                if (d.fast(2).k.bd === undefined) throw new Error('kept')
                if ($("c4").k !== undefined) throw new Error('plain')
                if (d[0].k !== undefined) throw new Error('a lane')
                if ('k' in $("c4")) throw new Error('has')
                return $perc(d.k.sd)
            })()
        `);
    });

    test('a lane read as a signal is its lane of the kit’s own $cycle', () => {
        const kit = 'const drums = $("bd [sd, bd]").kit()\n';
        for (const output of ['', '._velocity', '[0]', '._trig']) {
            const byName = execPatch(`${kit}out: $saw(drums.k.sd${output})`);
            const byLane = execPatch(`${kit}out: $saw(drums[1]${output})`);
            expect(findModules(byName, '$cycle')).toHaveLength(1);
            expect(findModules(byName, '$saw')[0].params).toEqual(
                findModules(byLane, '$saw')[0].params,
            );
        }
    });

    test('a lane is a kit of its one symbol’s hits, the others resting', () => {
        const shape = (kit: object) =>
            JSON.stringify(patternPayload(kit), (key, value: unknown) =>
                /^(span|Rest|source|all_spans)$/.test(key) ? key : value,
            );
        const drums = $("bd'3(3,8) [sd, bd?]*2").kit() as unknown as KitHandle;
        expect(shape(drums.k.bd)).toBe(
            shape($("bd'3(3,8) [~, bd?]*2").kit(['bd'])),
        );
    });

    test('a lane reads through every wrapper around the kit', () => {
        const kits = [
            '$("bd sd").kit().fast(2)',
            '$("bd sd").kit().slow("2 1").struct("x x")',
            '$("bd sd").fast(2).kit().beat("0,1", 4)',
            '$arrange([1, $("bd sd").kit()], [1, $("sd").kit()])',
        ];
        for (const kit of kits) {
            const patch = execPatch(`out: ${kit}.k.sd.fast(2)`);
            const [cycle, ...others] = findModules(patch, '$cycle');
            expect(others).toEqual([]);
            const wire = JSON.stringify(cycle.params.pattern);
            expect(wire).toContain('"symbols":["sd"]');
            expect(wire).not.toContain('"symbols":["bd"');
        }
    });

    test('a lane takes the pattern methods, and lends its rhythm', () => {
        for (const pattern of [
            'drums.k.sd.fast(2)',
            'drums.k.bd.struct(drums.k.ch)',
            'drums.k.bd.ribbon(0, 2)',
            'drums.k.bd.cycle({ ribbon: [0, 2] })',
            '$cycle(drums.k.bd)',
            '$("c2 e2").struct(drums.k.bd)',
            '$arrange([1, drums.k.bd], [1, drums.k.bd.fast(2)])',
        ]) {
            const patch = execPatch(
                `const drums = $("bd*2, ~ sd, ch*8").kit()\nout: ${pattern}`,
            );
            expect(validatePatchGraph(patch), pattern).toEqual([]);
            expect(findModules(patch, '$cycle'), pattern).toHaveLength(1);
        }
    });

    test('a rhythm comes from the kit before its sequencer settings', () => {
        const patch = (rhythm: string) =>
            'const beat = $("bd sd").kit()\n' +
            'const drums = beat.velocity(3)\n' +
            `out: $("c2").struct(${rhythm}).saw()`;
        expect(() => execPatch(patch('drums.k.bd'))).toThrow(
            /Name the pattern, or its kit, before calling \.velocity/,
        );
        expect(validatePatchGraph(execPatch(patch('beat.k.bd')))).toEqual([]);
    });

    test('a changed lane keeps the kit’s sequencer settings', () => {
        const [cycle] = findModules(
            execPatch('out: $("bd sd").kit().ribbon(0, 2).k.sd.fast(2)'),
            '$cycle',
        );
        expect(cycle.params.ribbon).toEqual([0, 2]);
    });

    test('a lane has no pitch and one lane', () => {
        for (const [call, error] of [
            ['scale("c(maj)")', /a kit has no pitch for .scale/],
            ['trans("1")', /a kit has no pitch for .trans/],
            ['shift(1)', /a kit has no pitch for .shift/],
            ['glide(0.1)', /a kit has no pitch for .glide/],
            ['lanes(2)', /lane count is fixed by its symbols/],
        ] as const) {
            expect(() => execPatch(`out: $("bd").kit().k.bd.${call}`)).toThrow(
                error,
            );
        }
    });

    test('plays one lane per symbol', () => {
        execPatch(`
            const drums = $("bd").kit(['bd', 'sd', 'ch'])
            out: (() => {
                if (drums.length !== 3) throw new Error(String(drums.length))
                if ($("bd").kit().length !== 8) throw new Error('default kit')
                return drums
            })()
        `);
    });

    test('refuses .lanes() on a kit', () => {
        expect(() =>
            execPatch(`out: $("bd sd").kit(['bd', 'sd']).lanes(3)`),
        ).toThrow(/a kit's lane count is fixed by its symbols/);
        expect(() =>
            execPatch(`out: $("bd sd").kit(['bd', 'sd']).lanes(2)`),
        ).toThrow(/a kit's lane count is fixed by its symbols/);
    });

    test('a kit hit may not start twice at once', () => {
        for (const [src, marked] of [
            ['bd, bd', '»bd«, »bd«'],
            ['[bd sd], [bd ch]', '[»bd« sd], [»bd« ch]'],
            ['<bd sd>, bd', '<»bd« sd>, »bd«'],
        ]) {
            expect(() => execPatch(`out: $("${src}").kit()`)).toThrow(
                `\`bd\` starts twice at the same moment in \`${marked}\`; keep only one`,
            );
        }
        expect(() => execPatch('out: $("[bd,[bd,bd]]").kit()')).toThrow(
            '`bd` starts 3 times at the same moment in `[»bd«,[»bd«,»bd«]]`; keep only one',
        );
        expect(() => execPatch('out: $("bd").kit().beat("0, 0", 4)')).toThrow(
            '`bd` starts twice at the same moment in `»bd«` and `»0«, »0«`; keep only one',
        );
        execPatch('out: $("bd").kit().struct("x, x")');
        execPatch('out: $("bd, [~ bd], ch*4, oh*3").kit()');
    });

    test('default hits outside a kit point at .kit()', () => {
        expect(() => execPatch(`out: $("${DEFAULT_KIT.join(' ')}")`)).toThrow(
            '`bd` names a kit hit: play it in a kit, with .kit()',
        );
    });

    test('any other word outside a kit names every word the kit needs', () => {
        expect(() => execPatch('out: $("bd kick, sd bd")')).toThrow(
            "`bd` names a kit hit: play it in a kit, with .kit(['bd', 'kick', 'sd'])",
        );
    });

    test('the kit a word outside one needs covers every section', () => {
        expect(() =>
            execPatch('out: $arrange([1, $("bd")], [1, $("kick")])'),
        ).toThrow(
            "`bd` names a kit hit: play it in a kit, with .kit(['bd', 'kick'])",
        );
    });

    test('a word in an operand pattern is refused without a kit fix', () => {
        expect(() => execPatch('out: $("bd").kit().struct("bd")')).toThrow(
            "`bd` is a word, and only a kit's pattern plays words",
        );
    });
});
