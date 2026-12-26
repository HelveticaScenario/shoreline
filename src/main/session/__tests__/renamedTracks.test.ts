import type { ModuleSchema } from '@modular/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import schemasJson from '../../../../crates/modular/schemas.json';
import { createSessionSim, type SessionSim } from './sessionSim';

const schemas = schemasJson as unknown as ModuleSchema[];

/** Tracks of which each is in turn the first, one in the middle and the last. */
const TRACKS = ["a: $saw('c2')", "b: $sine('e4').hpf(200)", 'c: $noise()'];

let sim: SessionSim;
beforeEach(async () => {
    sim = createSessionSim({
        guestPeerIds: ['ana', 'ben'],
        hostPeerId: 'host',
        initialSource: TRACKS.join('\n'),
        schemas,
    });
    await sim.run('host');
});
afterEach(() => sim.dispose());

const after = (code: string) => sim.docText().indexOf(code) + code.length;

const lines = () => sim.committedSource()!.split('\n');

describe.each(TRACKS.map((track, i) => [track[0], i] as const))(
    'track %s, renamed by one performer and edited by another',
    (name, i) => {
        const renamed = TRACKS[i].replace(':', 'x:');
        const edited = `${renamed}.amp(2)`;
        beforeEach(() => {
            sim.editAt('ana', after(name === 'a' ? 'a' : `\n${name}`), 0, 'x');
            sim.editAt('ben', after(renamed), 0, '.amp(2)');
        });

        it.each([
            ['ana', 'ben', `${name}x`],
            ['ben', 'ana', name],
        ])(
            'plays under one name in the update of %s, who is asked first',
            async (peer, other, statement) => {
                const edits = [{ peerId: other, statement }];
                expect(await sim.ask(peer)).toMatchObject({
                    edits,
                    kind: 'needs',
                });
                expect(lines()).toEqual(TRACKS);
                await sim.ask(peer, 'Immediate', edits);
                expect(lines()).toEqual(TRACKS.with(i, edited));
            },
        );

        it('plays under one name once the other renames it too', async () => {
            sim.peer('ben').undo.undo();
            sim.editAt('ben', after(`${name}x`), 0, 'y');
            const edits = [{ peerId: 'ana', statement: name }];
            expect(await sim.ask('ben')).toMatchObject({
                edits,
                kind: 'needs',
            });
            await sim.ask('ben', 'Immediate', edits);
            expect(lines()).toEqual(TRACKS.with(i, renamed.replace('x', 'xy')));
        });

        it('waits in the update of whoever renamed it for an edit that is not finished', async () => {
            sim.editAt('ben', after(renamed), '.amp(2)'.length, '.amp(');
            expect(await sim.ask('ana')).toEqual({
                edits: [{ peerId: 'ben', statement: `${name}x` }],
                isUnfinished: true,
                kind: 'needs',
            });
            sim.editAt('host', 0, 0, 'z: $noise()\n');
            await sim.run('host');
            expect(lines()).toEqual(['z: $noise()', ...TRACKS]);
        });

        it('is renamed by its performer once the edit is undone', async () => {
            sim.peer('ben').undo.undo();
            await sim.run('ben');
            expect(lines()).toEqual(TRACKS);
            await sim.run('ana');
            expect(lines()).toEqual(TRACKS.with(i, renamed));
        });
    },
);
