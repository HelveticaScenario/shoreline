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
        bob: ["b: $sine('e4')", "b: $sine('e4')\nc: $tri('g3')"],
        fred: {
            'adds a module': ["'g3')", "'g3').amp(2)"],
            'breaks it': ["$tri('g3')", "$tri('g3'"],
            'comments it out': ['c: $tri', '// c: $tri'],
            'deletes it': ["\nc: $tri('g3')", ''],
            'renames it': ['c: $tri', 'cc: $tri'],
            'types before it on its line': ['c: $tri', 'q; c: $tri'],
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
        bob: ["b: $sine('e4')", "b: $sine('e4')\nc: $tri('g3')\nd: $saw('a3')"],
        fred: {
            'comments out the first': ['c: $tri', '// c: $tri'],
            'comments out the second': ['d: $saw', '// d: $saw'],
            'deletes the first': ["\nc: $tri('g3')", ''],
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
    const { undo } = sim.peer(peer);
    while (undo.undoStack.length > 0) {
        undo.undo();
    }
}

/** What is there once Bob is done, with what Fred did to it, if anything, undone. */
async function leaves(
    bob: Edit,
    fred: Edit | null,
    meanwhile: () => Promise<void> | void,
): Promise<object> {
    sim = createSessionSim({
        guestPeerIds: ['bob', 'fred', 'cy'],
        hostPeerId: 'host',
        initialSource: PATCH,
        schemas,
    });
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
});
