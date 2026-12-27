import type { ModuleSchema } from '@modular/core';
import { afterEach, describe, expect, it } from 'vitest';
import schemasJson from '../../../../crates/modular/schemas.json';
import { createSessionSim, type SessionSim } from './sessionSim';

const schemas = schemasJson as unknown as ModuleSchema[];
const PATCH = `a: $saw('c2').lpf(800, 1)
b: $sine('e4')
z: $noise()
`;
let sim: SessionSim;

/** What is replaced, and what by. */
type Edit = readonly [from: string, to: string];

/** What Bob does, and each thing Fred does to it and undoes. */
const EDITS: Record<string, { bob: Edit; fred: Record<string, Edit> }> = {
    'a commented-out track': {
        bob: ['b: $sine', '// b: $sine'],
        fred: {
            'types in it': ["'e4", "'e45"],
            'uncomments it': ['// b: $sine', 'b: $sine'],
        },
    },
    'a deleted module': {
        bob: ['.lpf(800, 1)', ''],
        fred: {
            'puts it back': ["'c2')", "'c2').lpf(800, 1)"],
            'types there': ["'c2')", "'c2').amp(2)"],
        },
    },
    'a new module': {
        bob: ['800, 1)', '800, 1).hpf(200)'],
        fred: {
            'adds one before it': ['.hpf', '.amp(2).hpf'],
            'breaks it': ['hpf(200)', 'hpf(200'],
            'deletes it': ['.hpf(200)', ''],
            'types in it': ['200', '2000'],
        },
    },
    'a new option': {
        bob: ['800, 1)', '800, 1, { drive: 2 })'],
        fred: {
            'adds another': ['drive: 2', 'drive: 2, mode: 1'],
            'breaks it': ['{ drive', '{{ drive'],
            'types in it': ['drive: 2', 'drive: 25'],
        },
    },
    'a new track': {
        bob: ["b: $sine('e4')", "b: $sine('e4')\nc: $pulse('g3')"],
        fred: {
            'adds a module': ["'g3')", "'g3').amp(2)"],
            'breaks it': ["$pulse('g3')", "$pulse('g3'"],
            'comments it out': ['c: $pulse', '// c: $pulse'],
            'deletes it': ["\nc: $pulse('g3')", ''],
            'renames it': ['c: $pulse', 'cc: $pulse'],
            'types before it on its line': ['c: $pulse', 'q; c: $pulse'],
        },
    },
    'a new value': {
        bob: ["'e4'", "'g4'"],
        fred: {
            'deletes it': ["'g4'", ''],
            'puts the old one back': ["'g4'", "'e4'"],
            'replaces it': ["'g4'", "'a4'"],
        },
    },
    'a renamed track': {
        bob: ['b: $sine', 'bb: $sine'],
        fred: {
            'changes its value': ["'e4'", "'f4'"],
            'types in its name': ['bb: $sine', 'bbb: $sine'],
        },
    },
    'two new tracks': {
        bob: [
            "b: $sine('e4')",
            "b: $sine('e4')\nc: $pulse('g3')\nd: $saw('a3')",
        ],
        fred: {
            'comments out the first': ['c: $pulse', '// c: $pulse'],
            'comments out the second': ['d: $saw', '// d: $saw'],
            'deletes the first': ["\nc: $pulse('g3')", ''],
        },
    },
};

/** What happens elsewhere before Fred undoes it. */
const MEANWHILE: Record<string, () => Promise<void> | void> = {
    'a line above it is added': () =>
        type('cy', ['a: $saw', 'y: $noise()\na: $saw']),
    'a line below it is added and plays': async () => {
        type('cy', ['z: $noise', 'y: $noise()\nz: $noise']);
        await sim.run('cy');
    },
    nothing: () => {},
    'the line below it is deleted': () => type('cy', ['\nz: $noise()', '']),
    'the line below it is changed by Bob': () =>
        type('bob', ['z: $noise', 'zz: $noise']),
};

/** Types an edit a key at a time, as few as it takes. */
function type(peer: string, [from, to]: Edit): void {
    const at = sim.docText().indexOf(from);
    expect(at, `"${from}" in ${sim.docText()}`).toBeGreaterThanOrEqual(0);
    const isKept = (i: number) => i < from.length && from[i] === to[i];
    let start = 0;
    while (isKept(start)) {
        start++;
    }
    let tail = 0;
    while (
        tail < Math.min(from.length, to.length) - start &&
        from.at(-1 - tail) === to.at(-1 - tail)
    ) {
        tail++;
    }
    for (let end = from.length - tail; end > start; end--) {
        sim.editAt(peer, at + end - 1, 1, '');
    }
    for (let i = start; i < to.length - tail; i++) {
        sim.editAt(peer, at + i, 0, to[i]);
    }
}

function undoAll(peer: string): void {
    const { undo, undoStep } = sim.peer(peer);
    while (undo.undoStack.length > 0) {
        undoStep();
    }
}

function begin(
    initialSource = PATCH,
    whileValidating?: () => void,
): SessionSim {
    return createSessionSim({
        guestPeerIds: ['bob', 'fred', 'cy'],
        hostPeerId: 'host',
        initialSource,
        schemas,
        whileValidating,
    });
}

/** What is there once Bob is done, with what Fred did to it, if anything, undone. */
async function leaves(
    bob: Edit,
    fred: Edit | null,
    meanwhile: () => Promise<void> | void,
): Promise<object> {
    sim = begin();
    await sim.run('host');
    type('bob', bob);
    if (fred) {
        type('fred', fred);
    }
    await meanwhile();
    undoAll('fred');
    const left = { owners: sim.claimOwners(), text: sim.docText() };
    const { source } = await sim.run('bob');
    sim.dispose();
    return { ...left, bobs: source };
}

afterEach(() => {
    sim.dispose();
});

describe('an edit that someone else edits and then undoes', () => {
    const cases = Object.entries(EDITS).flatMap(([what, { bob, fred }]) =>
        Object.entries(fred).map(([how, each]) => ({ bob, each, how, what })),
    );
    it.each(cases)(
        'is its performer’s again: $what, when Fred $how',
        async ({ bob, each }) => {
            for (const [what, meanwhile] of Object.entries(MEANWHILE)) {
                expect(await leaves(bob, each, meanwhile), what).toEqual(
                    await leaves(bob, null, meanwhile),
                );
            }
        },
    );

    it.each([
        ['right below another', '\n'],
        ['below a blank line', '\n\n'],
        ['below several', '\n\n\n'],
    ])(
        'is its performer’s again: a renamed last track %s, when Fred deletes it',
        async (_, above) => {
            const playing = `a: $saw('c2')${above}z: $noise()`;
            sim = begin(playing);
            await sim.run('host');
            type('bob', ['z: $noise', 'hat: $noise']);
            const text = sim.docText();
            const line = 'hat: $noise()';
            sim.editAt('fred', text.indexOf(line), line.length, '');
            type('cy', ["'c2'", "'d2'"]);
            const { source } = await sim.run('cy');
            sim.peer('fred').undo.undo();
            expect((await sim.run('fred')).source).toBe(source);
            expect((await sim.run('bob')).source).toBe(sim.docText());
        },
    );

    it.each<[string, Edit, Edit | null]>([
        ['the line', ["\nbb: $sine('g4')", ''], null],
        ['the line while Cy types', ["\nbb: $sine('g4')", ''], ['', '//\n']],
        ['one of the two while Cy types', ['bb', 'c'], ['', '//\n']],
        ['every line', [PATCH, ''], null],
    ])(
        'are their performers’ again: two on one line, when Fred replaces %s',
        async (_, [from, to], elsewhere) => {
            sim = begin();
            await sim.run('host');
            type('bob', ["'e4'", "'g4'"]);
            type('cy', ['b: $sine', 'bb: $sine']);
            const [owners, text] = [sim.claimOwners(), sim.docText()];
            const at = Math.max(0, text.indexOf(from));
            const length = from === PATCH ? text.length : from.length;
            sim.editAt('fred', at, length, to);
            if (elsewhere) {
                type('cy', elsewhere);
            }
            sim.peer('fred').undo.undo();
            expect(sim.docText()).toBe((elsewhere?.[1] ?? '') + text);
            expect(sim.claimOwners()).toMatchObject(owners);
            expect((await sim.run('fred')).source).toBe(PATCH);
        },
    );

    // What Fred leaves of the lines plays, and is no longer part of Bob's track.
    it.each([
        ['both lines', '\nz: $noise()', "\nc: $pulse('g3')"],
        ['what is on both', 'z: $noise()', "c: $pulse('g3')"],
        [
            'its line and what is on the other',
            'z: $noise()',
            "\nc: $pulse('g3')",
        ],
        [
            'what is on it and the other line',
            '\nz: $noise()',
            "c: $pulse('g3')",
        ],
    ])(
        'is its performer’s again: a new last track, when Fred deletes it and the one before, %s, and plays',
        async (_, before, last) => {
            sim = begin(PATCH.trimEnd());
            await sim.run('host');
            type('bob', ['z: $noise()', "z: $noise()\nc: $pulse('g3')"]);
            type('fred', [before, '']);
            const { undo } = sim.peer('fred');
            undo.stopCapturing();
            const text = sim.docText();
            sim.editAt('fred', text.indexOf(last), last.length, '');
            await sim.run('fred');
            undo.undo();
            expect(sim.docText()).toBe(text);
            expect(sim.claimOwners()).toEqual({ 'track:c': 'bob' });
        },
    );
});

describe('a deleted track that is put back', () => {
    it('is another’s to change, if it was undone while that update was on its way', async () => {
        const [track, next] = PATCH.split(/\n/);
        let isUndone = true;
        sim = begin(PATCH, () => {
            if (!isUndone) {
                isUndone = true;
                sim.peer('bob').undo.undo();
            }
        });
        await sim.run('host');
        sim.editAt('fred', track.length, next.length + 1, '');
        sim.editAt('bob', 0, track.length, '');
        isUndone = false;
        await sim.run('bob');
        expect(sim.docText()).toBe(PATCH.replace(`\n${next}`, ''));
        type('cy', ["'c2'", "'d2'"]);
        const { source } = await sim.run('cy');
        expect(source).toContain(track.replace("'c2'", "'d2'"));
        expect(source).toContain(next);
    });

    it('has the value that someone else gave it, once others are added below it', async () => {
        sim = begin("a: $saw('c2')\nb: $sine('c2')");
        await sim.run('host');
        const edit = (who: string, prior: string, gone: string, text = '') =>
            sim.editAt(
                who,
                sim.docText().indexOf(prior + gone) + prior.length,
                gone.length,
                text,
            );
        edit('bob', "b: $sine('c2')", '', '\nc: $noise()');
        edit('fred', 'b: $sine(', "'c2'", "'e2'");
        edit('bob', "a: $saw('c2')", "\nb: $sine('e2')");
        edit('fred', 'c: $noise()', '', "\nd: $pulse('g2')");
        sim.peer('bob').undoStep();
        expect(sim.docText()).toBe(
            "a: $saw('c2')\nb: $sine('e2')\nc: $noise()\nd: $pulse('g2')",
        );
        expect(sim.claimOwners()).toEqual({
            'track:b::sine.freq': 'fred',
            'track:c': 'bob',
            'track:d': 'fred',
        });
    });
});

describe('an option that someone moved and someone else deleted', () => {
    const [before, after] = ['{ gain: 1, pan: 2 }', '{ pan: 2, gain: 1 }'];
    const replace = (peer: string, from: string, to: string) =>
        sim.editAt(peer, sim.docText().indexOf(from), from.length, to);

    it.each<[string, () => void]>([
        ['undoes that', () => sim.peer('fred').undo.undo()],
        ['types it back', () => replace('fred', '{ pan', '{ gain: 1, pan')],
    ])('is nobody’s once the one who moved it %s', async (_, putBack) => {
        const playing = `x: $saw('c2').track(${before})\n`;
        sim = begin(playing);
        await sim.run('host');
        replace('fred', before, after);
        sim.peer('fred').undo.stopCapturing();
        replace('bob', ', gain: 1', '');
        putBack();
        expect(sim.docText()).toBe(playing);
        expect(sim.claimOwners()).toEqual({});
        for (const who of ['bob', 'fred']) {
            expect(sim.preview(who)).toMatchObject({
                needs: [],
                source: expect.stringContaining('gain: 1'),
            });
        }
    });
});
