import type { SourceEdit } from '@shoreline/lang';
import { describe, expect, it } from 'vitest';
import { createSessionSim, type SessionSim } from './sessionSim';

const NOTE = "bass: $saw('c2')\n";
const LPF = '    .lpf(800)\n';
const REVERB = '    .reverb(2)\n';
const AMP = '    .amp(3)\n';

async function startSession(): Promise<SessionSim> {
    const sim = createSessionSim({
        guestPeerIds: ['ana', 'ben'],
        hostPeerId: 'host',
        initialSource: NOTE + LPF + REVERB + AMP,
    });
    await sim.run('host');
    return sim;
}

function placeOf(sim: SessionSim, text: string): SourceEdit {
    const start = sim.docText().indexOf(text);
    expect(start).not.toBe(-1);
    return { end: start + text.length, start, text: '' };
}

const after = (sim: SessionSim, code: string, text: string) => {
    const { end } = placeOf(sim, code);
    return { end, start: end, text };
};

const make = (sim: SessionSim, peerId: string, ...edits: SourceEdit[]) => {
    const { doc, text: live } = sim.peer(peerId);
    doc.transact(() => {
        for (const { end, start, text } of edits.toSorted(
            (a, b) => b.start - a.start,
        )) {
            live.delete(start, end - start);
            live.insert(start, text);
        }
    }, 'local');
};

/** The edits Monaco sends for each way to move a line below the next one. */
const MOVES: Record<
    string,
    (sim: SessionSim, peerId: string, line: string, next: string) => void
> = {
    'copying it, then deleting the first': (sim, peerId, line, next) => {
        make(sim, peerId, after(sim, next, line));
        make(sim, peerId, placeOf(sim, line));
    },
    'cutting and pasting': (sim, peerId, line, next) => {
        make(sim, peerId, placeOf(sim, line));
        make(sim, peerId, after(sim, next, line));
    },
    'dragging it': (sim, peerId, line, next) => {
        make(sim, peerId, placeOf(sim, line), after(sim, next, line));
    },
    // Monaco carries the next line over the one that moves.
    'pressing Alt+Down': (sim, peerId, line, next) => {
        const { start } = placeOf(sim, line);
        make(
            sim,
            peerId,
            { end: start, start, text: next },
            placeOf(sim, next),
        );
    },
    'retyping it': (sim, peerId, line, next) => {
        const { end, start } = placeOf(sim, line);
        for (let at = end; at > start; at--) {
            make(sim, peerId, { end: at, start: at - 1, text: '' });
        }
        const from = placeOf(sim, next).end;
        for (const [i, text] of Array.from(line).entries()) {
            make(sim, peerId, { end: from + i, start: from + i, text });
        }
    },
};

const plays = async (sim: SessionSim, peerId: string) =>
    (await sim.run(peerId)).source;

describe.each(Object.entries(MOVES))('moving a module by %s', (_, move) => {
    it('is no part of an update by someone who edits the rest of the track', async () => {
        const sim = await startSession();
        move(sim, 'ben', LPF, REVERB);
        sim.editReplace('ana', 'c2', 'd2');
        sim.editReplace('ana', '(3)', '(4)');
        expect(sim.claimOwners()).toEqual({
            'track:bass::amp.0': 'ana',
            'track:bass::order': 'ben',
            'track:bass::saw.0': 'ana',
        });
        const [note, amp] = [NOTE.replace('c2', 'd2'), AMP.replace('3', '4')];
        expect(await plays(sim, 'ana')).toBe(note + LPF + REVERB + amp);
        expect(await plays(sim, 'ben')).toBe(note + REVERB + LPF + amp);
        expect(sim.claimOwners()).toEqual({});
    });

    it('passes whole to whoever then edits a module that moved', async () => {
        const sim = await startSession();
        move(sim, 'ben', LPF, REVERB);
        sim.editReplace('ana', '800', '400');
        expect(sim.claimOwners()).toEqual({ 'track:bass::order': 'ana' });
        expect(await plays(sim, 'ben')).toBe(NOTE + LPF + REVERB + AMP);
        expect(await plays(sim, 'ana')).toBe(sim.docText());
    });
});

it('leaves a value that a module moves past with whoever changed it', async () => {
    const sim = await startSession();
    sim.editReplace('ana', '(2)', '(4)');
    const reverb = REVERB.replace('2', '4');
    MOVES['cutting and pasting'](sim, 'ben', LPF, reverb);
    expect(await plays(sim, 'ben')).toBe(NOTE + REVERB + LPF + AMP);
    expect(await plays(sim, 'ana')).toBe(NOTE + reverb + LPF + AMP);
});

it('ends when the modules go back', async () => {
    const sim = await startSession();
    MOVES['cutting and pasting'](sim, 'ben', LPF, REVERB);
    MOVES['cutting and pasting'](sim, 'ana', REVERB, LPF);
    expect(sim.claimOwners()).toEqual({});
});
