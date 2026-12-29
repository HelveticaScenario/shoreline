import type { ModuleSchema } from '@modular/core';
import { createFacetParamResolver } from '@shoreline/lang';
import { describe, expect, it } from 'vitest';
import schemasJson from '../../../../crates/modular/schemas.json';
import { summarizeFacets } from '../historyFacets';

const resolve = createFacetParamResolver(
    schemasJson as unknown as ModuleSchema[],
);

describe('summarizeFacets', () => {
    it('names added and removed slots', () => {
        expect(
            summarizeFacets(
                'bass: $saw("c2")\nlead: $sine("c4")',
                'bass: $saw("c2")\npad: $tri("e3")',
            ),
        ).toEqual(['+pad', '−lead']);
    });

    it('lists every slot of the root as added', () => {
        expect(summarizeFacets(null, 'bass: $saw("c2")')).toEqual(['+bass']);
    });

    it('labels a changed param by name with its short new text', () => {
        expect(
            summarizeFacets(
                'bass: $saw("c2").lpf(400, 0.5)',
                'bass: $saw("c3").lpf(800, 0.5).track({ gain: 3 })',
                resolve,
            ),
        ).toEqual([
            'bass: saw.freq "c3"',
            'bass: lpf.cutoff 800',
            'bass: track',
        ]);
    });

    it.each([
        ['$saw(["c2", "e2"])', '$saw(["c2", "g2"])', 'saw.freq item "g2"'],
        ['$adsr(b, { attack: 1 })', '$adsr(b, { attack: 3 })', 'adsr.attack 3'],
        ['$slider("Cutoff", 2)', '$slider("Cutoff", 3)', 'Cutoff 3'],
        ['$lpf(b, 1 / 8)', '$lpf(b, 1 / 16)', 'lpf.cutoff 16'],
        ['b._lp', 'b._hp', '._hp'],
    ])('says what changed as the editor does: %s to %s', (was, is, entry) => {
        expect(summarizeFacets(`a: ${was}`, `a: ${is}`, resolve)).toEqual([
            `a: ${entry}`,
        ]);
    });

    it.each([
        ['into a group', 'dot', 'dot$shapes', '$shapes'],
        ['to another group', 'dot$shapes', 'dot$rings', '$rings'],
    ])('names where a picture that moved %s plays', (_, was, is, suffix) => {
        expect(
            summarizeFacets(
                `${was}: $v.shape(0.1)`,
                `${is}: $v.shape(0.1)`,
                resolve,
            ),
        ).toEqual([`dot: routing ${suffix}`]);
    });

    it('names a statement that is no track by what it is', () => {
        expect(
            summarizeFacets(
                '$setTempo(120)\nx = 2\nconsole.log(1)',
                '$setTempo(130)\nx = 3',
                resolve,
            ),
        ).toEqual(['$setTempo: setTempo.tempo 130', 'x', '−console.log']);
    });

    it('leaves out new text of 16 characters or more', () => {
        expect(
            summarizeFacets(
                'bass: $saw("c2").lpf(400)',
                'bass: $saw("c2").lpf(400 + 1234567890 + 12345)',
                resolve,
            ),
        ).toEqual(['bass: lpf.cutoff']);
    });

    it('names a slot that changed shape', () => {
        expect(summarizeFacets('const x = 1', 'const x = [1, 2]')).toEqual([
            'x',
        ]);
    });

    it('says nothing when nothing changed', () => {
        expect(summarizeFacets('a: $sine(440)', 'a: $sine(440)')).toEqual([]);
    });

    it('leaves out what only has another layout, unless nothing else changed', () => {
        const before = 'a: $sine(440)\nb: $sine(440)';
        const laidOut = 'a: $sine(\n  440,\n)';
        expect(
            summarizeFacets(before, `${laidOut}\nb: $sine(220)`, resolve),
        ).toEqual(['b: sine.freq 220']);
        expect(
            summarizeFacets(before, `${laidOut}\nb: $sine(440)`, resolve),
        ).toEqual(['a']);
    });

    it('shows six entries and how many more', () => {
        const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
        const src = names.map((n) => `${n}: $sine(440)`).join('\n');
        expect(summarizeFacets('', src)).toEqual([
            '+a',
            '+b',
            '+c',
            '+d',
            '+e',
            '+f',
            '+2 more',
        ]);
    });

    it('tells a repeated statement from the others of its kind', () => {
        const [one, two] = ['console.log(1)', 'console.log(2)'];
        const both = `${one}\n${two}`;
        expect(summarizeFacets(both, two)).toEqual(['−console.log']);
        expect(summarizeFacets(two, both)).toEqual(['+console.log']);
    });

    it('leaves out type declarations', () => {
        const before = 'type Note = string\na: $sine(440)';
        const after = 'type Note = number\na: $sine(440)';
        expect(summarizeFacets(before, after)).toEqual([]);
    });
});
