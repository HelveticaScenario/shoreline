import type { ModuleSchema } from '@modular/core';
import * as fc from 'fast-check';
import { afterAll, describe, expect, it } from 'vitest';
import schemasJson from '../../../../crates/modular/schemas.json';
import type { SessionPlaybackCommand } from '../../../shared/sessionTypes';
import { songSlotsOf } from '../../../shared/song/songSlots';
import { SONG_PEER_ID } from '../../../shared/song/songTypes';
import { fuzzOptions } from '../../song/__tests__/fuzzRuns';
import { closeCompiler } from '../../song/__tests__/songPlayerHarness';
import { FILE, hostSongSim, type HostSongSim } from './hostSongSim';

const schemas = schemasJson as unknown as ModuleSchema[];

afterAll(closeCompiler);

const PEERS = ['host', 'ana', 'bo'];
const SLOTS = ['bass', 'drums', 'lead'];
const NOTES = ['c2', 'd2', 'e2', 'f2'];
/** The song owns these; `lead` is every peer's. */
const SCOPE = ['bass', 'drums'];

type Slots = Map<string, string>;

const textOf = (slots: Slots): string =>
    [...slots].map(([slot, note]) => `${slot}: $saw('${note}')`).join('\n');

const BUFFER: Slots = new Map(SLOTS.map((slot) => [slot, 'c2']));
const SCENES: Record<string, Slots> = {
    drop: new Map([
        ['bass', 'g1'],
        ['drums', 'a1'],
        ['lead', 'b1'],
    ]),
    intro: new Map([['bass', 'a1']]),
    outro: new Map([
        ['drums', 'b1'],
        ['bass', 'c3'],
    ]),
};
const SCENE_NAMES = Object.keys(SCENES);

/** The note of each slot of `source`, by name. */
function notesOf(source: string): Slots {
    const notes = new Map<string, string>();
    for (const [name, slot] of songSlotsOf(source)) {
        notes.set(name, /'([^']*)'/.exec(slot.sourceText)?.[1] ?? '?');
    }
    return notes;
}

type Op =
    | { kind: 'advance' }
    | { kind: 'edit'; peer: number; slot: string; note: string }
    /** A run that leaves its text as it plays, sent as the session moves a bar while it waits. */
    | { kind: 'run'; peer: number; across: boolean }
    | { kind: 'reattach'; slot: string };

const opArbitrary: fc.Arbitrary<Op> = fc.oneof(
    { arbitrary: fc.constant({ kind: 'advance' } as const), weight: 3 },
    {
        arbitrary: fc.record({
            kind: fc.constant('edit' as const),
            note: fc.constantFrom(...NOTES),
            peer: fc.integer({ max: PEERS.length - 1, min: 0 }),
            slot: fc.constantFrom(...SLOTS),
        }),
        weight: 2,
    },
    {
        arbitrary: fc.record({
            across: fc.boolean(),
            kind: fc.constant('run' as const),
            peer: fc.integer({ max: PEERS.length - 1, min: 0 }),
        }),
        weight: 2,
    },
    {
        arbitrary: fc.record({
            kind: fc.constant('reattach' as const),
            slot: fc.constantFrom(...SCOPE),
        }),
        weight: 1,
    },
);

/** The buffer's text, what every peer plays, the slots the song gave back, and where the session is. */
interface Model {
    doc: Slots;
    committed: Slots;
    detached: Set<string>;
    bar: number;
    seen: number;
}

type RunCommand = Extract<SessionPlaybackCommand, { kind: 'run' }>;

/**
 * Takes the commands broadcast since the model last looked: each of the
 * song's runs sets the attached slots to its cue's scene, the rest as they
 * were; a peer's run plays what the model plays.
 */
function takeRuns(s: HostSongSim, model: Model, cues: string[]): void {
    const fresh = s.sim.broadcasts.slice(model.seen);
    model.seen = s.sim.broadcasts.length;
    for (const command of fresh) {
        expect(command.kind).toBe('run');
        const run = command as RunCommand;
        if (run.senderId !== SONG_PEER_ID) {
            expect(notesOf(run.source), run.senderId).toEqual(model.committed);
            continue;
        }
        const index = run.song?.cue;
        expect(index, 'a song run that hands nothing back').toBeDefined();
        const scene = SCENES[cues[index!]];
        for (const slot of SCOPE) {
            if (model.detached.has(slot)) {
                continue;
            }
            const note = scene.get(slot);
            if (note === undefined) {
                model.committed.delete(slot);
            } else {
                model.committed.set(slot, note);
            }
        }
        expect(notesOf(run.source), `cue ${index}`).toEqual(model.committed);
    }
}

async function play(cues: string[], ops: Op[]): Promise<void> {
    const s = hostSongSim({
        guestPeerIds: PEERS.slice(1),
        initialSource: textOf(BUFFER),
        scenes: Object.fromEntries(
            SCENE_NAMES.map((name) => [name, textOf(SCENES[name])]),
        ),
        schemas,
    });
    try {
        await s.start();
        const model: Model = {
            bar: 2.1,
            committed: new Map(BUFFER),
            detached: new Set(),
            doc: new Map(BUFFER),
            seen: s.sim.broadcasts.length,
        };
        await s.at(model.bar);
        const script = [
            `scope(${SCOPE.map((slot) => `'${slot}'`).join(', ')});`,
            'export async function arrange() {',
            ...cues.map((name) => `    await cue('${name}', { bars: 2 });`),
            '}',
        ].join('\n');
        expect(await s.song.start(FILE, script)).toBeNull();
        await s.at((model.bar += 0.1));
        takeRuns(s, model, cues);
        for (const op of ops) {
            await apply(s, model, op, cues);
            expect(
                notesOf(s.sim.committedSource() ?? ''),
                'what every peer plays',
            ).toEqual(model.committed);
            expect(new Set(s.song.state().detached)).toEqual(model.detached);
        }
    } finally {
        s.dispose();
    }
}

async function apply(
    s: HostSongSim,
    model: Model,
    op: Op,
    cues: string[],
): Promise<void> {
    switch (op.kind) {
        case 'advance':
            await s.at((model.bar += 1));
            takeRuns(s, model, cues);
            return;
        case 'reattach':
            if (model.detached.delete(op.slot)) {
                await s.song.reattach(FILE, op.slot);
                takeRuns(s, model, cues);
            }
            return;
        case 'edit': {
            const doc = s.sim.docText();
            const line = doc
                .split('\n')
                .find((l) => l.startsWith(`${op.slot}:`));
            if (line === undefined) {
                return;
            }
            const at = doc.indexOf(line) + line.indexOf("'") + 1;
            s.sim.editAt(PEERS[op.peer], at, 2, op.note);
            const edited = model.doc.get(op.slot) !== op.note;
            model.doc.set(op.slot, op.note);
            await s.sim.run(PEERS[op.peer], 'NextBar');
            // An edit that leaves the text as it was claims nothing.
            if (edited && model.committed.get(op.slot) !== op.note) {
                model.committed.set(op.slot, op.note);
                if (SCOPE.includes(op.slot)) {
                    model.detached.add(op.slot);
                }
            }
            takeRuns(s, model, cues);
            return;
        }
        case 'run': {
            const run = s.sim.run(PEERS[op.peer], 'NextBar');
            if (op.across) {
                await s.at((model.bar += 1));
            }
            await run;
            takeRuns(s, model, cues);
            return;
        }
    }
}

describe("the song's cues and three peers' runs", () => {
    it('commit what a model commits: the song plays its attached slots, users the rest', async () => {
        await fc.assert(
            fc.asyncProperty(
                fc.array(fc.constantFrom(...SCENE_NAMES), {
                    maxLength: 4,
                    minLength: 1,
                }),
                fc.array(opArbitrary, { maxLength: 12, minLength: 1 }),
                play,
            ),
            fuzzOptions(25),
        );
    });
});
