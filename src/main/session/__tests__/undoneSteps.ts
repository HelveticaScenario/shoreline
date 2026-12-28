import type { ModuleSchema } from '@modular/core';
import type { EditKind } from '../../../shared/sessionTypes';
import { afterEach, expect } from 'vitest';
import schemasJson from '../../../../crates/modular/schemas.json';
import { createSessionSim, type SessionSim } from './sessionSim';
import { keysOf } from './writtenEdits';

const schemas = schemasJson as unknown as ModuleSchema[];

export type Undo = readonly [who: string, what: 'redo' | 'undo'];
/** Who edits what: where it is, with what goes between two bars, and the new text. */
export type Edit = readonly [
    who: string,
    place: string,
    text: string,
    kind?: EditKind,
];

export const ANN_UNDOES: Undo = ['ann', 'undo'];
export const BEN_UNDOES: Undo = ['ben', 'undo'];
export const ANN_REDOES: Undo = ['ann', 'redo'];
export const BEN_REDOES: Undo = ['ben', 'redo'];

/** The session of the test that runs. */
export let sim: SessionSim;

export async function begin(playing: string): Promise<void> {
    sim = createSessionSim({
        guestPeerIds: ['ann', 'ben'],
        hostPeerId: 'host',
        initialSource: playing,
        schemas,
        undoCaptureTimeout: 1e9,
    });
    await sim.run('host');
}

function make(step: Edit | Undo, isTyped: boolean): void {
    const [who, place, text, kind = 'typing'] = step;
    const peer = sim.peer(who);
    if (text === undefined) {
        (place === 'undo' ? peer.undoStep : peer.redoStep)();
        return;
    }
    const [before, gone, after] = place.split('|');
    const at = sim.docText().indexOf(before + gone + after);
    expect(at, place).not.toBe(-1);
    const start = at + before.length;
    const edit = { end: start + gone.length, start, text };
    for (const key of keysOf(edit, isTyped && kind === 'typing')) {
        sim.editAt(who, key.start, key.end - key.start, key.text, kind);
    }
}

/** A patch without its space, and without a comma or braces around nothing. */
export const bare = (source: string) =>
    source
        .replaceAll(/\s+/g, '')
        .replaceAll(/,(?=[)\]}])/g, '')
        .replaceAll(',{}', '');

/** Makes steps one by one, with each edit typed key by key or pasted. */
export const makeAll = (steps: readonly (Edit | Undo)[], isTyped: boolean) =>
    steps.forEach((step) => make(step, isTyped));

/** Has each test of a file end its session. */
export function endEach(): void {
    afterEach(() => {
        sim.dispose();
    });
}
