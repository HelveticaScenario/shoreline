/**
 * A bare reference to a multi-output module stands for the output that fits
 * the input it is plugged into. A named output is always that output.
 */

import { describe, expect, test } from 'vitest';
import { runPatch } from './runPatch';

type Cable = { module: string; port: string; lane?: number };

/** The cables feeding `param` of the first module of `moduleType`. */
function cables(source: string, moduleType: string, param: string): Cable[] {
    const module = runPatch(source).patch.modules.find(
        (m) => m.moduleType === moduleType,
    );
    const value = (module!.params as Record<string, unknown>)[param];
    return (Array.isArray(value) ? value : [value]) as Cable[];
}

function ports(source: string, moduleType: string, param: string): string[] {
    return cables(source, moduleType, param).map((c) => c.port);
}

describe('resolution by input type', () => {
    test('a pitch input takes the cycle cv', () => {
        expect(ports(`out: $saw($('c e g'))`, '$saw', 'freq')).toEqual(['cv']);
    });

    test('a trig input takes the cycle trig', () => {
        expect(ports(`out: $perc($('c e g'))`, '$perc', 'trigger')).toEqual([
            'trig',
        ]);
    });

    test('a gate input takes the cycle gate', () => {
        expect(ports(`out: $adsr($('c e g'))`, '$adsr', 'gate')).toEqual([
            'gate',
        ]);
    });

    test('a control input takes the default, not another cv output', () => {
        expect(
            ports(`out: $sine('c').amp($('0 2 5'))`, '$amp', 'factor'),
        ).toEqual(['cv']);
    });

    test('a config-object input resolves by its own type', () => {
        expect(
            ports(
                `const seq = $('c e')\nout: $saw(seq, { restart: seq })`,
                '$saw',
                'restart',
            ),
        ).toEqual(['trig']);
    });

    test('$bars gives freq to pitch and frequency inputs, seconds elsewhere', () => {
        expect(ports(`out: $sine($bars(1 / 4))`, '$sine', 'freq')).toEqual([
            'freq',
        ]);
        expect(
            ports(`out: $saw('c2').lpf($bars(1 / 4))`, '$lpf', 'cutoff'),
        ).toEqual(['freq']);
        expect(
            ports(
                `out: $super($bars(1 / 4), (f) => $sine(f))`,
                '$unison',
                'input',
            ),
        ).toEqual(['freq']);
        expect(
            ports(`out: $saw('c2').delay($bars(3 / 16))`, '$delayRead', 'time'),
        ).toEqual(['seconds']);
        expect(
            ports(
                `out: $perc($('0*4'), { decay: $bars(1 / 8) })`,
                '$perc',
                'decay',
            ),
        ).toEqual(['seconds']);
        expect(ports(`out: $bars(1 / 4).vToHz()`, '$vToHz', 'input')).toEqual([
            'freq',
        ]);
        expect(ports(`out: $sine($bars()._seconds)`, '$sine', 'freq')).toEqual([
            'seconds',
        ]);
        expect(
            ports(
                `out: $perc($('0*4'), { decay: $bars()._freq })`,
                '$perc',
                'decay',
            ),
        ).toEqual(['freq']);
    });

    test('a signal nested in an object resolves by its own input type', () => {
        const eq = runPatch(
            `out: $saw('c2').eq({ sections: [{ type: 'peak', freq: $bars(1 / 4), gain: $bars(1 / 4) }] })`,
        ).patch.modules.find((m) => m.moduleType === '$eq');
        const [band] = (eq!.params as { sections: Record<string, Cable>[] })
            .sections;
        expect(band.freq.port).toBe('freq');
        expect(band.gain.port).toBe('seconds');
    });

    test('$bars chains off a signal and defaults to 1 bar when called bare', () => {
        expect(
            ports(`out: $sine($('0.25 0.5').bars())`, '$sine', 'freq'),
        ).toEqual(['freq']);
        expect(ports(`out: $sine($bars())`, '$sine', 'freq')).toEqual(['freq']);
    });
});

describe('explicit outputs', () => {
    test('a named output is never re-resolved', () => {
        expect(ports(`out: $perc($('c e g')._cv)`, '$perc', 'trigger')).toEqual(
            ['cv'],
        );
        expect(ports(`out: $saw($('c e g')._trig)`, '$saw', 'freq')).toEqual([
            'trig',
        ]);
    });

    test('the default output has a named property', () => {
        expect(
            ports(`out: $perc($clock._playhead)`, '$perc', 'trigger'),
        ).toEqual(['playhead']);
    });
});

describe('arrays', () => {
    test('roots collected in an array resolve per element', () => {
        const source = `const seqs = []
for (let i = 0; i < 3; i++) {
    seqs.push($('c e g'))
}
out: $sine(seqs).amp($perc(seqs))`;
        const { patch } = runPatch(source);
        expect(
            patch.modules.filter((m) => m.moduleType === '$cycle'),
        ).toHaveLength(3);
        expect(ports(source, '$sine', 'freq')).toEqual(['cv', 'cv', 'cv']);
        expect(ports(source, '$perc', 'trigger')).toEqual([
            'trig',
            'trig',
            'trig',
        ]);
        expect(cables(source, '$perc', 'trigger').map((c) => c.module)).toEqual(
            cables(source, '$sine', 'freq').map((c) => c.module),
        );
    });
});

describe('chaining', () => {
    test('. resolves the receiver by the chained module', () => {
        expect(ports(`out: $('0*8').perc()`, '$perc', 'trigger')).toEqual([
            'trig',
        ]);
        expect(ports(`out: $('0*8').adsr()`, '$adsr', 'gate')).toEqual([
            'gate',
        ]);
        expect(ports(`out: $('c e g').saw()`, '$saw', 'freq')).toEqual(['cv']);
    });

    test('a chain method reads its receiver as cv', () => {
        expect(ports(`out: $('c e g').amp(2)`, '$amp', 'input')).toEqual([
            'cv',
        ]);
    });
});

describe('chain method options', () => {
    test('an option resolves by its own input', () => {
        expect(
            ports(
                `out: $sine('c').erratic(1, { trigger: $('c e') })`,
                '$erratic',
                'trigger',
            ),
        ).toEqual(['trig']);
    });
});

describe('a root read as a signal itself', () => {
    test('is the output a cv input takes', () => {
        expect(ports(`out: $sine($('c e')[0])`, '$sine', 'freq')).toEqual([
            'cv',
        ]);
    });
});

describe('a scoped root', () => {
    function scopedPorts(source: string): string[] {
        return runPatch(source).patch.scopes.flatMap((s) =>
            s.lanes.map((l) => l.portName),
        );
    }

    test('draws the output its input takes', () => {
        expect(scopedPorts('out: $perc($`0`.scope())')).toEqual(['trig']);
    });

    test('draws the output it is first resolved to', () => {
        expect(
            scopedPorts(
                'const seq = $`c e`.scope()\nout: $adsr(seq)\nout2: $saw(seq)',
            ),
        ).toEqual(['gate']);
    });

    test('follows only the value its scope returns', () => {
        expect(
            scopedPorts('const seq = $`0`\nout: $perc(seq)\nseq.scope()'),
        ).toEqual(['cv']);
    });

    test('scoped twice, each scope draws where its own copy is plugged in', () => {
        expect(
            scopedPorts(
                'const seq = $`c e`\nout: $adsr(seq.scope())\nout2: $saw(seq.scope())',
            ),
        ).toEqual(['gate', 'cv']);
    });

    test('is recorded only where it is plugged in', () => {
        expect(
            runPatch('out: $perc($`0`.scope())').outputResolutions.map(
                ({ slot, output }) => `${slot} ${output}`,
            ),
        ).toEqual(['trigger trig']);
    });

    test('never plugged in, draws the output it reads as itself', () => {
        expect(scopedPorts('$`c e`.scope()')).toEqual(['cv']);
    });

    test('read by name, draws the output it reads as itself', () => {
        expect(scopedPorts('out: $perc($`0`.scope()._gate)')).toEqual(['cv']);
    });

    test('beside a scope of a named output, draws the output it reads as itself', () => {
        expect(
            scopedPorts('const seq = $`g4`\nseq.scope()\nseq._gate.scope()'),
        ).toEqual(['cv', 'gate']);
    });

    test('a slice of it plugged in takes it too', () => {
        expect(
            scopedPorts('const seq = $`[c,e]`.scope()\nout: $perc(seq[1])'),
        ).toEqual(['trig', 'trig']);
    });

    test('joined with another and plugged in takes both', () => {
        expect(
            scopedPorts(
                'const a = $`c`.scope()\nconst b = $`e`.scope()\nout: $adsr(a.concat(b))',
            ),
        ).toEqual(['gate', 'gate']);
    });

    test('a scoped pattern takes pattern methods, and draws itself as it was', () => {
        const { patch } = runPatch(
            'const seq = $`c e`.scope().fast(2)\nout: $perc(seq)',
        );
        const kindOf = (id: string) => {
            const { params } = patch.modules.find((m) => m.id === id)!;
            return (params.pattern as { __kind: string }).__kind;
        };
        const [lane] = patch.scopes[0].lanes;
        expect(lane.portName).toBe('cv');
        expect(kindOf(lane.moduleId)).toBe('ParsedPattern');
        expect(
            patch.modules
                .filter((m) => m.moduleType === '$cycle')
                .map((m) => kindOf(m.id))
                .sort(),
        ).toEqual(['FastPattern', 'ParsedPattern']);
    });

    test('a scoped pattern shares the sequencer of the pattern', () => {
        const { patch } = runPatch(
            'const seq = $`c e`\nout: $saw(seq).amp($perc(seq.scope().scope()))',
        );
        expect(
            patch.modules.filter((m) => m.moduleType === '$cycle'),
        ).toHaveLength(1);
        expect(
            patch.scopes.flatMap((s) => s.lanes.map((l) => l.portName)),
        ).toEqual(['trig', 'trig']);
    });

    test('a scoped kit draws what its hits are plugged in as', () => {
        expect(
            new Set(
                scopedPorts(
                    'const drums = $`bd sd`.kit().scope()\nkick: $tr808.kick(drums.k.bd)',
                ),
            ),
        ).toEqual(new Set(['trig']));
    });

    test.each([
        'drums.scope()',
        'const _ = drums.scope()',
        'kick: $tr808.kick(drums.scope().fast(2).k.bd)',
        'snare: $tr808.snare(drums.k.sd.scope().fast(2))',
        '$cycle(drums).scope()',
        'drums.fast(2).scope()',
    ])('a kit never plugged in draws its triggers: %s', (line) => {
        expect(
            new Set(
                scopedPorts(
                    `const drums = $\`bd sd\`.kit(['bd', 'sd'])\n${line}`,
                ),
            ),
        ).toEqual(new Set(['trig']));
    });

    test.each(['drums.cycle()', '$cycle(drums)'])(
        'a scoped kit $cycle keeps its hits by name, and draws what they are plugged in as: %s',
        (cycle) => {
            const { patch } = runPatch(
                `const drums = $\`bd sd\`.kit(['bd', 'sd'])
const played = ${cycle}.scope().scope()
snare: $adsr(played.k.sd)`,
            );
            const [{ id }, ...others] = patch.modules.filter(
                (m) => m.moduleType === '$cycle',
            );
            expect(others).toEqual([]);
            const adsr = patch.modules.find((m) => m.moduleType === '$adsr')!;
            expect([adsr.params.gate].flat()).toEqual([
                expect.objectContaining({ lane: 1, module: id, port: 'gate' }),
            ]);
            expect(
                new Set(
                    patch.scopes.flatMap((s) => s.lanes.map((l) => l.portName)),
                ),
            ).toEqual(new Set(['gate']));
        },
    );

    test('a kit joined with notes and never plugged in draws the pitch', () => {
        expect(
            new Set(scopedPorts("$`bd`.kit(['bd']).concat($`c`).scope()")),
        ).toEqual(new Set(['cv']));
    });

    test('a scoped pattern keeps its $cycle settings', () => {
        const { patch } = runPatch(
            'const seq = $`c3 e3`.groove(0).lanes(3).scope().fast(2)\nout: $saw(seq)',
        );
        const cycles = patch.modules.filter((m) => m.moduleType === '$cycle');
        expect(cycles).toHaveLength(2);
        for (const { params } of cycles) {
            expect(params).toMatchObject({ groove: 0, lanes: 3 });
        }
    });

    test('a named output draws that output', () => {
        expect(scopedPorts('out: $perc($`0`._gate.scope())')).toEqual(['gate']);
    });
});

describe('a call that throws', () => {
    test('leaves the next call recording as usual', () => {
        const { outputResolutions } = runPatch(
            `const seq = $('c e')\ntry { $sine('c').amp('nope') } catch {}\nout: $adsr(seq)`,
        );
        expect(outputResolutions.map((r) => `${r.slot} ${r.output}`)).toEqual([
            'gate gate',
        ]);
    });
});

describe('resolution records', () => {
    function records(source: string) {
        return runPatch(source).outputResolutions.map(
            ({ callAnchor, slot, output }) =>
                `${source.slice(0, callAnchor).split('\n').length} ${slot} ${output}`,
        );
    }

    test('module calls record the param each root went into', () => {
        expect(
            records(`const seq = $('c e g')\nout: $saw(seq).amp($perc(seq))`),
        ).toEqual(['2 freq cv', '2 trigger trig']);
    });

    test('array elements record their index', () => {
        expect(
            records(`const a = $('c')\nconst b = $('e')\nout: $perc([a, b])`),
        ).toEqual(['3 trigger.0 trig', '3 trigger.1 trig']);
    });

    test('. records the chained module param', () => {
        expect(records(`out: $('0*8').perc()`)).toEqual(['1 trigger trig']);
    });

    test('chain methods record the receiver and argument index', () => {
        expect(
            records(
                `const seq = $('c e g')\nout: seq.range(0, 1, -5, 5)\nout2: $sine('1hz').range(seq, 5)`,
            ),
        ).toEqual(['2 receiver cv', '3 0 cv']);
    });

    test('a receiver that only reads outputs is recorded', () => {
        expect(records(`const seq = $('c e g')\nout: seq`)).toEqual([
            '2 receiver cv',
        ]);
    });

    test('named outputs and single-output modules record nothing', () => {
        expect(
            records(
                `const seq = $('c e g')\nout: $saw(seq._cv).amp($perc(seq._trig))`,
            ),
        ).toEqual([]);
    });

    test('a helper function records at its own call sites', () => {
        expect(
            records(
                `function voice(s) {\n    return $saw(s).amp($perc(s))\n}\nout: voice($('c e g'))`,
            ),
        ).toEqual(['2 freq cv', '2 trigger trig']);
    });
});
