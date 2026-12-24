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
/** What plays if `author` updates, bringing in what they need if asked to. */
function played(copy: Replica, author: string, withNeeds = false): string {
    const { tree } = copy.compose(author, withNeeds);
    return tree ? printPatch(tree.root) : 'refused';
}

function update(copy: Replica, author: string, withNeeds = false): void {
    copy.commit(copy.compose(author, withNeeds).tree!);
}

/** One performer writes and the other sees it. */
function write(from: Replica, to: Replica, source: string): void {
    to.receive(from.write(source));
}

const owners = (copy: Replica) => copy.claims.map(({ author }) => author);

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

    it('lose what they wrote in a step the other deletes', () => {
        const { ana, ben } = duet("bass: $saw('c2').lpf(800, 2)");
        write(ana, ben, "bass: $saw('c2').lpf($abs(800), 2)");
        write(ben, ana, "bass: $saw('c2')");
        expect(owners(ana)).toEqual(['ben']);
        expect(played(ana, 'ana')).toBe(printPatch(ana.played.root));
        expect(played(ana, 'ben')).toBe(tidy("bass: $saw('c2')"));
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

describe('code that has never played', () => {
    const bass = "bass: $saw('c2')";
    const lead = "lead: $sine('c4').lpf('800hz')";

    it('is one claim, held by whoever last edited any of it', () => {
        const { ana, ben } = duet(bass);
        write(ben, ana, `${bass}\n${lead}`);
        expect(owners(ana)).toEqual(['ben']);
        write(ana, ben, `bass: $saw('d2')\n${lead.replace('800', '400')}`);
        expect(owners(ana)).toEqual(['ana', 'ana']);
        expect(played(ana, 'ben')).toBe(tidy(bass));
        expect(played(ana, 'ana')).toBe(ana.text);
    });

    it.each([
        ['a deletion', "lead: $sine('c4')"],
        ['a hole', "lead: $sine('c4').lpf(_)"],
        ['a new step', `${lead}.gain(3)`],
        ['a line switched off', `// ${lead}`],
    ])('changes hands on %s', (_, next) => {
        const { ana, ben } = duet(bass);
        write(ana, ben, `${bass}\n${lead}`);
        write(ben, ana, `${bass}\n${next}`);
        expect(owners(ana)).toEqual(['ben']);
        expect(played(ana, 'ana')).toBe(tidy(bass));
    });

    it('does not change hands on a blank line', () => {
        const { ana, ben } = duet(bass);
        write(ana, ben, `${bass}\n${lead}`);
        write(ben, ana, `${bass}\n\n${lead}`);
        expect(owners(ana)).toEqual(['ana']);
    });

    it('is a claim of its own inside code that plays', () => {
        const { ana, ben } = duet("bass: $saw('c2').gain(3)");
        write(ben, ana, "bass: $saw('c2').lpf('800hz', 2).gain(3)");
        write(ana, ben, "bass: $saw('d2').lpf('800hz', 2).gain(3)");
        expect(owners(ana).toSorted()).toEqual(['ana', 'ben']);
        write(ana, ben, "bass: $saw('d2').lpf('800hz', 4).gain(3)");
        expect(owners(ana)).toEqual(['ana', 'ana']);
        expect(played(ana, 'ana')).toBe(ana.text);
    });

    it('takes in the new code inside it, whoever wrote that', () => {
        const { ana, ben } = duet("bass: $saw('c2')");
        write(ben, ana, "bass: $mix([$saw('c2')])");
        write(ana, ben, "bass: $mix([$saw('c2'), $sine($lfo(1))])");
        expect(owners(ana)).toEqual(['ana']);
        expect(played(ana, 'ben')).toBe(tidy("bass: $saw('c2')"));
        expect(played(ana, 'ana')).toBe(ana.text);
    });

    it('is as many claims as it has edits once it plays', () => {
        const { ana, ben } = duet(bass);
        write(ben, ana, `${bass}\n${lead}`);
        update(ana, 'ben');
        write(ana, ben, `${bass}\n${lead.replace('800', '400')}`);
        write(
            ben,
            ana,
            `${bass}\n${lead.replace('800hz', '400hz').replace('c4', 'd4')}`,
        );
        expect(owners(ana).toSorted()).toEqual(['ana', 'ben']);
    });

    it('has its arguments in one claim, since each moves the others', () => {
        const { ana, ben } = duet('a: $f(1)');
        write(ana, ben, 'a: $f(1, 2)');
        write(ben, ana, 'a: $f(1, 2, 3)');
        expect(played(ana, 'ana')).toBe(tidy('a: $f(1)'));
        expect(played(ana, 'ben')).toBe(tidy('a: $f(1, 2, 3)'));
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
        write(ana, ben, typed);
        const { needs, problems, tree } = ben.compose('ana', true);
        expect(problems.map(({ author }) => author)).toEqual(['ana']);
        expect(needs).toEqual([]);
        expect(tree).toBeNull();
    });

    it('never stops anyone else', () => {
        const { ana, ben } = duet('bass: $saw(1).lpf(800)\nkick: $sine(1)');
        write(ana, ben, 'bass: $saw(1).lpf(_)\nkick: ');
        write(ben, ana, 'bass: $saw(3).lpf(_)\nkick: ');
        expect(played(ben, 'ben')).toBe(
            tidy('bass: $saw(3).lpf(800)\nkick: $sine(1)'),
        );
    });

    it('is not that of someone whose edit another undid', () => {
        const source = 'const n = 1\nlead: $saw(n)';
        const { ana, ben } = duet(source);
        write(ana, ben, '// const n = 1\nlead: $saw(n)');
        write(ben, ana, source);
        expect(ana.claims).toEqual([]);
        expect(played(ana, 'ana')).toBe(tidy(source));
    });

    it('is a name taken away from code that plays', () => {
        const { ana, ben } = duet('const n = 1\nlead: $saw(n)');
        write(ana, ben, 'lead: $saw(n)');
        const { problems } = ben.compose('ana');
        expect(problems.map(({ name }) => name)).toEqual(['n']);
    });
});

describe("an update that needs someone else's claim", () => {
    const start = 'lead: $saw(1)';
    const declared = 'const notes = $`c e`\nlead: $saw(1)';
    const used = 'const notes = $`c e`\nlead: $saw(notes)';

    function dependent() {
        const { ana, ben: fred } = duet(start);
        write(fred, ana, declared);
        write(ana, fred, used);
        return { ana, fred };
    }

    it('is refused, and says whose', () => {
        const { ana } = dependent();
        const { needs, problems, tree } = ana.compose('ana');
        expect(needs.map(({ author }) => author)).toEqual(['ben']);
        expect(problems).toEqual([]);
        expect(tree).toBeNull();
        expect(played(ana, 'ben')).toBe(tidy(declared));
    });

    it('can bring the claim in, which stays theirs until it plays', () => {
        const { ana } = dependent();
        const { tree } = ana.compose('ana', true);
        expect(printPatch(tree!.root)).toBe(tidy(used));
        expect(owners(ana).toSorted()).toEqual(['ana', 'ben']);
        ana.commit(tree!);
        expect(ana.claims).toEqual([]);
    });

    it('leaves them what they write after it is queued', () => {
        const { ana, fred } = dependent();
        const { tree } = ana.compose('ana', true);
        write(fred, ana, used.replace('c e', 'g b'));
        ana.commit(tree!);
        expect(printPatch(ana.played.root)).toBe(tidy(used));
        expect(owners(ana)).toEqual(['ben']);
        expect(played(ana, 'ben')).toBe(ana.text);
    });

    it('is refused even so while that claim is unfinished', () => {
        const { ana, fred } = dependent();
        write(fred, ana, used.replace('$`c e`', '$f(_)'));
        const { problems, tree } = ana.compose('ana', true);
        expect(problems.map(({ author }) => author)).toEqual(['ben']);
        expect(tree).toBeNull();
    });

    it('brings in what that claim needs in turn', () => {
        const { ana, ben } = duet(start);
        const cy = new Replica('c', 'cy');
        cy.receive(ana.history());
        const lines = ['const a = 1', 'const b = a', 'lead: $saw(b)'];
        const ops = [
            cy.write(`${lines[0]}\n${start}`),
            (ben.receive(cy.history()),
            ben.write(`${lines[0]}\n${lines[1]}\n${start}`)),
        ];
        ana.receive(ops.flat());
        ana.write(lines.join('\n'));
        const { needs } = ana.compose('ana');
        expect(needs.map(({ author }) => author).toSorted()).toEqual([
            'ben',
            'cy',
        ]);
        expect(played(ana, 'ana', true)).toBe(ana.text);
    });

    it('does not need new values of names that play already', () => {
        const { ana, ben: fred } = duet('const n = 1\nlead: $saw(1)');
        write(fred, ana, 'const n = _\nlead: $saw(1)');
        write(ana, fred, 'const n = _\nlead: $saw(n)');
        expect(played(ana, 'ana')).toBe(tidy('const n = 1\nlead: $saw(n)'));
    });

    it('can give a name the other declared a new value', () => {
        const { ana, ben } = duet('n = $`c e`\nlead: $saw(n)');
        const ops = ben.write('n = $`c e`\nn = n.fast(2)\nlead: $saw(n)');
        ana.receive(ops);
        expect(played(ana, 'ana')).toBe(tidy('n = $`c e`\nlead: $saw(n)'));
        const { tree } = ana.compose('ben');
        expect(printPatch(tree!.root, 'run')).toBe(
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
