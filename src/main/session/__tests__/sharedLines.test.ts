import type { ModuleSchema } from '@modular/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import schemasJson from '../../../../crates/modular/schemas.json';
import { createSessionSim, type SessionSim } from './sessionSim';

const schemas = schemasJson as unknown as ModuleSchema[];
const A = "a: $saw('c2').lpf(800, 1)";
const B = "b: $sine('e4').hpf(200)";
const C = "c: $pulse('g3')";
const D = 'd: $noise()';
const X = "x: $tri('a1')";
const Y = "y: $saw('a2')";
const PATCH = [A, B, C, D].join('\n');

let sim: SessionSim;
let whileValidating: (() => void) | null;

beforeEach(async () => {
    whileValidating = null;
    sim = createSessionSim({
        guestPeerIds: ['bob', 'fred', 'cy'],
        hostPeerId: 'host',
        initialSource: PATCH,
        schemas,
        whileValidating: () => {
            const during = whileValidating;
            whileValidating = null;
            during?.();
        },
    });
    await sim.run('host');
});
afterEach(() => {
    sim.dispose();
});

/** Where `code` is in the text everyone sees. */
function placeOf(code: string): number {
    const at = sim.docText().indexOf(code);
    expect(at, `"${code}" in ${sim.docText()}`).toBeGreaterThanOrEqual(0);
    return at;
}

/** Deletes `code` in one edit, as a cut does. */
const cut = (peer: string, code: string) =>
    sim.editAt(peer, placeOf(code), code.length, '');

const paste = (peer: string, before: string, code: string) =>
    sim.editAt(peer, placeOf(before) + before.length, 0, code);

/** Types `code` after `before`, a key at a time. */
function type(peer: string, before: string, code: string): void {
    const at = placeOf(before) + before.length;
    code.split('').forEach((key, i) => {
        sim.editAt(peer, at + i, 0, key);
    });
}

const undo = (peer: string, times = 1) => {
    for (let i = 0; i < times; i++) {
        sim.peer(peer).undo.undo();
    }
};

/** The lines that play once `peer` updates. */
const update = async (peer: string) =>
    (await sim.run(peer)).source.split('\n').filter((line) => line !== '');

describe('code typed onto a track that someone else added', () => {
    const adds: Record<string, () => void> = {
        'above a line': () => paste('bob', `${C}\n`, `${X}\n`),
        'at the end': () => paste('bob', D, `\n${X}`),
        'below a line': () => type('bob', C, `\n${X}`),
        'between blank lines': () => paste('bob', `${C}\n`, `\n${X}\n\n`),
    };
    it.each(Object.entries(adds))(
        'plays on that track, added %s',
        async (_, add) => {
            add();
            type('host', X, '.amp(2)');
            const played = await update('host');
            expect(played).toEqual(expect.arrayContaining([A, B, C, D]));
            expect(played).toContain(`${X}.amp(2)`);
        },
    );

    it.each(Object.entries(adds))(
        'plays on that track on a line of its own, added %s',
        async (_, add) => {
            add();
            type('host', X, '\n  .amp(2)');
            const { source } = await sim.run('host');
            expect(source).toContain(`${X}\n  .amp(2)`);
            expect(source).toContain(`${C}\n`);
        },
    );

    it.each([X, Y])(
        'comments out only %s of two, and nothing that plays',
        async (track) => {
            paste('host', A, `\n${X}\n${Y}`);
            sim.editAt('bob', placeOf(track), 0, '// ');
            const played = await update('bob');
            expect(played).toEqual(expect.arrayContaining([A, B, C, D]));
            expect(played).toContain(`// ${track}`);
        },
    );

    it('plays on no other track once they commented theirs out', async () => {
        type('host', A, `\n${X}`);
        sim.editAt('bob', placeOf(X), 0, '// ');
        type('host', X, '.amp(2)');
        const played = await update('host');
        expect(played).toEqual(expect.arrayContaining([A, B, C, D]));
    });

    it('comments it out, and not a track that they deleted beside it', async () => {
        cut('bob', `${C}\n`);
        type('bob', B, `\n${X}`);
        sim.editAt('host', placeOf(X), 0, '// ');
        expect(await update('host')).toContain(C);
    });
});

describe('a line deleted where someone else deleted', () => {
    it.each([
        ['with the line break after it', "b: $sine('e4')\n"],
        ['with the line break before it', "\nb: $sine('e4')"],
        ['without a line break', "b: $sine('e4')"],
    ])('takes the module that they deleted at its end, %s', async (_, line) => {
        cut('host', '.hpf(200)');
        cut('bob', line);
        expect(await update('bob')).toEqual([A, C, D]);
    });

    it.each([
        ['above the last', `${C}\n`, `\n${D}`, [A, B, C]],
        ['below the first', `\n${B}`, `${A}\n`, [B, C, D]],
    ])('leaves them the line they deleted, %s', async (_, line, own, left) => {
        cut('bob', line);
        cut('host', own);
        expect(await update('host')).toEqual(left);
    });

    it('leaves them the track they renamed above it', async () => {
        type('host', 'a', 'q');
        sim.editReplace('host', "'e4'", "'b5'");
        cut('bob', "\nb: $sine('b5').hpf(200)");
        expect(await update('host')).toContain("aq: $saw('c2').lpf(800, 1)");
    });

    it('leaves them the line they deleted above the one they commented out', async () => {
        cut('fred', `${B}\n`);
        type('fred', `${A}\n`, '// ');
        cut('bob', '// ');
        expect(await update('bob')).toContain(B);
    });
});

describe('a line added below a track that someone else shortened', () => {
    beforeEach(() => {
        cut('bob', '.lpf(800, 1)');
    });

    it('leaves the track as it plays when pasted', async () => {
        paste('host', "a: $saw('c2')", `\n${X}`);
        expect(await update('host')).toEqual([A, X, B, C, D]);
    });

    it('leaves the track as it plays when typed while an update waits', async () => {
        whileValidating = () => type('fred', "a: $saw('c2')", `\n${X}`);
        await sim.run('cy');
        expect(await update('fred')).toEqual([A, X, B, C, D]);
    });
});

describe('code that is back to what plays', () => {
    it.each([
        ['fred', 'host'],
        ['host', 'fred'],
    ])(
        'is nobody’s once a name two changed is undone, by %s first',
        async (first, last) => {
            type('fred', '\nd', 'q');
            type('host', '\ndq', 'r');
            undo(first);
            undo(last);
            expect(sim.docText()).toBe(PATCH);
            expect(await update('fred')).toEqual([A, B, C, D]);
            expect(await update('host')).toEqual([A, B, C, D]);
        },
    );

    it('gives a renamed track back once a deletion of it is undone too', async () => {
        type('host', '\nb', 'q');
        const line = "bq: $sine('e4').hpf(200)";
        sim.editReplace('bob', '200', '300');
        cut('bob', "bq: $sine('e4').hpf(300)\n");
        undo('bob', 2);
        expect(sim.docText()).toContain(line);
        expect(await update('host')).toEqual([A, line, C, D]);
    });
});

it('plays an edit below a line that someone with broken code added', async () => {
    cut('fred', '$noise()');
    type('fred', 'd: ', '$noise(');
    type('fred', `${B}\n`, `${X}\n`);
    sim.editReplace('host', "'g3'", "'b5'");
    expect(await update('host')).toEqual([A, B, "c: $pulse('b5')", D]);
});

describe('a line that someone else emptied', () => {
    beforeEach(() => {
        cut('bob', C);
    });

    it.each([
        ['typed', type],
        ['pasted', paste],
    ])('stays theirs when a track is %s on it', async (_, write) => {
        write('host', `${B}\n`, X);
        expect(await update('host')).toEqual([A, B, C, X, D]);
        expect(await update('bob')).toEqual([A, B, X, D]);
    });

    it('takes nothing of the next line, deleted a key at a time, once it is back', async () => {
        for (
            let at = sim.docText().length - 1;
            at >= placeOf(B) + B.length + 1;
            at--
        ) {
            sim.editAt('host', at, 1, '');
        }
        undo('bob');
        expect(sim.docText()).toBe([A, B, C].join('\n'));
        expect(await update('bob')).toEqual([A, B, C, D]);
        expect(await update('host')).toEqual([A, B, C]);
    });

    it('is gone from only their update until it plays', async () => {
        type('host', `${B}\n`, X);
        expect(await update('bob')).toEqual([A, B, D]);
    });

    it.each([
        ['before', (at: number) => at - 1],
        ['after', (at: number) => at],
    ])(
        'stays theirs when the line break %s it is deleted',
        async (_, breakAt) => {
            sim.editAt('host', breakAt(placeOf(D) - 1), 1, '');
            expect(sim.docText()).toBe([A, B, D].join('\n'));
            expect(await update('host')).toEqual([A, B, C, D]);
            expect(await update('bob')).toEqual([A, B, D]);
        },
    );

    it('is asked for with a track of the same name', async () => {
        const again = "c: $saw('g3')";
        type('host', `${B}\n`, again);
        await expect(update('host')).rejects.toThrow('needs');
        expect(await update('bob')).toEqual([A, B, D]);
        expect(await update('host')).toEqual([A, B, again, D]);
    });

    it('stays theirs beside one that its next performer deletes', async () => {
        cut('host', `\n${D}`);
        type('host', `${B}\n`, X);
        expect(await update('host')).toEqual([A, B, C, X]);
        expect(await update('bob')).toEqual([A, B, X]);
    });
});

describe('edits to lines beside each other', () => {
    const comment = (peer: string, code: string) =>
        sim.editAt(peer, placeOf(code), 0, '// ');
    const cases: Record<string, [() => void, string, string[]]> = {
        'a line above one that someone else commented out': [
            () => {
                comment('bob', C);
                type('host', `${B}\n`, `${X}\n`);
                comment('host', A);
            },
            'host',
            [`// ${A}`, B, X, C, D],
        ],
        'a line above one that someone else is renaming': [
            () => {
                type('host', `${C}\n`, `${X}\n`);
                type('bob', '\nd', 's');
                type('bob', `${C}\n`, `${Y}\n`);
            },
            'host',
            [A, B, C, X, D],
        ],
        'a line above one that someone else just added': [
            () => {
                type('host', C, `\n${X}`);
                type('bob', `${C}\n`, `${Y}\n`);
            },
            'bob',
            [A, B, C, Y, D],
        ],
        'a new line, once the one below it is deleted': [
            () => {
                cut('bob', `${A}\n`);
                sim.editAt('host', 0, 0, `${X}\n`);
                cut('host', `${X}\n`);
                type('host', `${B}\n`, `${Y}\n`);
            },
            'bob',
            [B, C, D],
        ],
        'a line instead of one, and a blank one below it': [
            () => {
                cut('bob', A);
                sim.editAt('bob', 0, 0, X);
                type('bob', X, '\n');
                comment('host', X);
            },
            'host',
            [`// ${X}`, A, B, C, D],
        ],
        'a new track where they deleted one like it': [
            () => {
                cut('host', `${A}\n`);
                type('host', `${B}\n`, "x: $saw('d2')\n");
            },
            'host',
            [B, "x: $saw('d2')", C, D],
        ],
        'a value in a track renamed below a deleted line': [
            () => {
                type('host', '\nb', 'q');
                cut('host', `${A}\n`);
                sim.editReplace('bob', "'e4'", "'b5'");
                undo('bob');
            },
            'host',
            [B.replace('b', 'bq'), C, D],
        ],
        'the line below one that someone else renamed': [
            () => {
                type('bob', '\nb', 'q');
                cut('host', `\n${C}`);
            },
            'bob',
            [A, B.replace('b', 'bq'), C, D],
        ],
        'the last line, with a blank line where a track was renamed above it': [
            () => {
                cut('bob', D);
                type('host', '\nc', 'q');
                sim.editAt('bob', sim.docText().length - 1, 1, '');
            },
            'bob',
            [A, B, C],
        ],
        'the first line, with the blank line above a deleted one': [
            () => {
                cut('bob', `\n${B}`);
                cut('host', A);
                sim.editAt('host', 0, 1, '');
            },
            'host',
            [B, C, D],
        ],
        'a name, above a line that who renamed the track emptied': [
            () => {
                type('bob', 'a', 'q');
                cut('bob', B);
                cut('bob', '.lpf(800, 1)');
                type('host', 'aq', 'r');
            },
            'host',
            ["aqr: $saw('c2')", A, B, C, D],
        ],
        'a track below a blank line where someone else deleted one': [
            () => {
                type('bob', '\nb', 'q');
                cut('host', C);
                type('bob', `${B.replace('b', 'bq')}\n`, `\n${X}`);
            },
            'bob',
            [A, B.replace('b', 'bq'), C, X, D],
        ],
        'a blank line that someone left of a track they added': [
            () => {
                type('bob', A, `\n${X}`);
                cut('bob', X);
                sim.editAt('host', A.length + 1, 1, '');
            },
            'host',
            [A, B, C, D],
        ],
        'a line that someone emptied below one that another renamed': [
            () => {
                cut('fred', D);
                type('bob', '\nc', 'q');
                sim.editAt('host', sim.docText().length - 1, 1, '');
            },
            'host',
            [A, B, C, D],
        ],
        'a new line where two others deleted lines beside each other': [
            () => {
                cut('bob', `\n${B}`);
                cut('fred', A);
                X.split('').forEach((key, i) => sim.editAt('host', i, 0, key));
                sim.editAt('host', X.length, 0, '\n');
            },
            'host',
            [A, X, B, C, D],
        ],
        'a new last line where someone else emptied that': [
            () => {
                cut('host', `${C}\n`);
                cut('bob', D);
                type('host', `${B}\n`, X);
            },
            'host',
            [A, B, D, X],
        ],
        'a track above one that who added it renamed': [
            () => {
                cut('host', B);
                type('bob', '\nc', 'q');
                type('bob', `${A}\n`, `${X}\n`);
                type('host', X, '.amp(2)');
            },
            'host',
            [A, C, `${X}.amp(2)`, D],
        ],
    };
    it.each(Object.entries(cases))(
        'each play for who made them: %s',
        async (_, [edit, peer, lines]) => {
            edit();
            expect(await update(peer)).toEqual(lines);
        },
    );

    it('ask for the line that a comment mark would not be on without it', async () => {
        type('host', `${A}\n`, `${X}\n`);
        comment('host', B);
        sim.editReplace('bob', "'a1'", "'b5'");
        comment('host', "x: $tri('b5')");
        const edits = [{ peerId: 'bob', statement: "x: $tri('b5')" }];
        expect(await sim.ask('host')).toMatchObject({ edits, kind: 'needs' });
        expect(await sim.ask('host', 'Immediate', edits)).toMatchObject({
            kind: 'run',
            source: sim.docText(),
        });
    });

    it('keep their order once a deleted line is back below new code', async () => {
        paste('bob', `${C}\n`, `${X}\n`);
        const at = placeOf(X);
        for (let i = X.length; i >= 0; i--) {
            sim.editAt('fred', at + i, 1, '');
        }
        type('host', '\nd', 's');
        await sim.run('host');
        undo('fred', X.length + 1);
        expect(await update('bob')).toEqual([A, B, C, X, 'ds: $noise()']);
    });
});
