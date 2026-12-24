import { describe, expect, it } from 'vitest';
import { parsePatch } from '../parser';
import { printPatch } from '../print';
import { Replica } from '../replica';

/** Two performers on one patch that is playing. */
function duet(source: string) {
    const ana = new Replica('a', 'ana');
    const ben = new Replica('b', 'ben');
    const start = new Replica('s', 'start');
    const ops = start.write(source);
    for (const copy of [ana, ben]) {
        copy.receive(ops);
        copy.commit(copy.live);
    }
    return { ana, ben };
}

const tidy = (source: string) => printPatch(parsePatch(source).patch);
const played = (copy: Replica, author: string) =>
    printPatch(copy.compose(author).tree.root);

/** Both write at once, then both see it all. Returns what each would play. */
function together(source: string, a: string, b: string) {
    const { ana, ben } = duet(source);
    const [fromAna, fromBen] = [ana.write(a), ben.write(b)];
    ana.receive(fromBen);
    ben.receive(fromAna);
    expect(ana.text).toBe(ben.text);
    return {
        ana: played(ben, 'ana'),
        ben: played(ana, 'ben'),
        both: ana.text,
    };
}

describe('two performers', () => {
    it('each play only their own edit', () => {
        const result = together(
            "bass: $saw('c2').lpf(800).reverb(2)",
            "bass: $saw('d2').lpf(800).reverb(2)",
            "bass: $saw('c2').lpf(400).reverb(2)",
        );
        expect(result).toEqual({
            ana: tidy("bass: $saw('d2').lpf(800).reverb(2)"),
            ben: tidy("bass: $saw('c2').lpf(400).reverb(2)"),
            both: tidy("bass: $saw('d2').lpf(400).reverb(2)"),
        });
    });

    it('wrap a value inside a step the other deletes', () => {
        const result = together(
            "bass: $saw('c2').lpf($slider('Cutoff', 2, 0, 5), 2)",
            "bass: $saw('c2').lpf($slider('Cutoff', 2, 0, $abs(5)), 2)",
            "bass: $saw('c2')",
        );
        expect(result.both).toBe(tidy("bass: $saw('c2')"));
        expect(result.ana).toBe(
            tidy("bass: $saw('c2').lpf($slider('Cutoff', 2, 0, $abs(5)), 2)"),
        );
    });

    it('move a step while the other edits it', () => {
        const result = together(
            "bass: $saw('c2').lpf(800).reverb(2)",
            "bass: $saw('c2').reverb(2).lpf(800)",
            "bass: $saw('c2').lpf(400).reverb(2)",
        );
        expect(result).toEqual({
            ana: tidy("bass: $saw('c2').reverb(2).lpf(800)"),
            ben: tidy("bass: $saw('c2').lpf(400).reverb(2)"),
            both: tidy("bass: $saw('c2').reverb(2).lpf(400)"),
        });
    });

    it('switch a commented line on while the other plays on', () => {
        const source = 'n = $`c e`\n// n = $`g b`\nlead: $saw(n)';
        const result = together(
            source,
            source.replace('$saw', '$sine'),
            source.replace('// ', ''),
        );
        expect(result.ana).toBe(tidy(source.replace('$saw', '$sine')));
        expect(result.ben).toBe(tidy(source.replace('// ', '')));
    });
});

describe('unfinished code', () => {
    it.each([
        'bass: $saw(2).lpf(_)\nkick: $sine(1)',
        'bass: $saw(1).lpf(800).\nkick: $sine(2)',
        'bass: $saw(1).lpf(800)\nkick: $sine(2)\nlead: ',
        'bass: $mix([$saw(1), $saw(_)])\nkick: $sine(1)',
        'const _ = 1\nbass: $saw(1).lpf(800)\nkick: $sine(2)',
    ])('refuses its own author the whole of %j', (typed) => {
        const { ana, ben } = duet('bass: $saw(1).lpf(800)\nkick: $sine(1)');
        ben.receive(ana.write(typed));
        const run = ben.compose('ana');
        expect(run.problems).toHaveLength(1);
        expect(run.tree).toBe(ben.played);
    });

    it('never stops anyone else', () => {
        const result = duet('bass: $saw(1).lpf(800)\nkick: $sine(1)');
        const { ana, ben } = result;
        ben.receive(ana.write('bass: $saw(1).lpf(_)\nkick: '));
        ben.write('bass: $saw(3).lpf(_)\nkick: ');
        expect(ben.compose().problems).toEqual([]);
        expect(played(ben, 'ben')).toBe(
            tidy('bass: $saw(3).lpf(800)\nkick: $sine(1)'),
        );
    });

    it('is not that of someone whose edit another undid', () => {
        const source = 'const n = 1\nlead: $saw(n)';
        const { ana, ben } = duet(source);
        ben.receive(ana.write('// const n = 1\nlead: $saw(n)'));
        ana.receive(ben.write(source));
        expect(ana.compose().problems).toEqual([]);
        expect(played(ana, 'ana')).toBe(tidy(source));
    });

    it('is not that of someone whose waiting code another broke', () => {
        const { ana, ben } = duet('bass: $saw(1)');
        ben.receive(ana.write('bass: $saw(1)\nlead: 1 + 2'));
        ana.receive(ben.write('bass: $saw(1)\nlead: 1 + _'));
        expect(ana.compose().problems).toEqual([]);
        expect(played(ana, 'ana')).toBe(tidy('bass: $saw(1)\nlead: 1 + 2'));
        ana.commit(ana.compose().tree);
        expect(ana.compose('ben').problems).toHaveLength(1);
    });
});

describe("edits that need someone else's", () => {
    it('are refused for a name only the other declares', () => {
        const { ana, ben } = duet('lead: $saw(1)');
        ana.receive(ben.write('const notes = $`c e`\nlead: $saw(1)'));
        ana.write('const notes = $`c e`\nlead: $saw(notes).lpf(800)');
        const run = ana.compose();
        expect(run.problems.map(({ name }) => name)).toEqual(['notes']);
        expect(run.tree).toBe(ana.played);
        ana.commit(ana.compose('ben').tree);
        expect(played(ana, 'ana')).toBe(ana.text);
    });

    it('wait for the arguments before them', () => {
        const { ana, ben } = duet('a = $f(1)');
        ben.receive(ana.write('a = $f(1, 2)'));
        ana.receive(ben.write('a = $f(1, 2, 3)'));
        ana.write('a = $f(1, 2, 3, 4)');
        expect(played(ana, 'ben')).toBe(tidy('a = $f(1)'));
        expect(played(ana, 'ana')).toBe(tidy('a = $f(1, 2)'));
        for (const author of ['ana', 'ben', 'ana']) {
            ana.commit(ana.compose(author).tree);
        }
        expect(printPatch(ana.played.root)).toBe(ana.text);
    });

    it('can give a name the other declared a new value', () => {
        const { ana, ben } = duet('n = $`c e`\nlead: $saw(n)');
        const ops = ben.write('n = $`c e`\nn = n.fast(2)\nlead: $saw(n)');
        ana.receive(ops);
        expect(played(ana, 'ana')).toBe(tidy('n = $`c e`\nlead: $saw(n)'));
        const { tree } = ana.compose('ben');
        expect(printPatch(tree.root, 'run')).toBe(
            'let n = $`c e`\nn = n.fast(2)\nlead: $saw(n)\n',
        );
    });

    it('keep a name one gives a value while the other takes its first', () => {
        const source = 'let n = $`c e`\nlead: $saw(1)';
        const result = together(
            source,
            'let n = $`c e`\nn = $`g b`\nlead: $saw(1)',
            'lead: $saw(1)',
        );
        expect(result.both).toBe('const n = $`g b`\nlead: $saw(1)\n');
    });

    it('share one name when both declare it', () => {
        const result = together(
            'lead: $saw(1)',
            'const n = 1\nlead: $saw(1)',
            'lead: $saw(1)\nconst n = 2',
        );
        expect(result.both).toBe('let n = 1\nlead: $saw(1)\nn = 2\n');
        expect(result.ben).toBe('lead: $saw(1)\nconst n = 2\n');
    });
});
