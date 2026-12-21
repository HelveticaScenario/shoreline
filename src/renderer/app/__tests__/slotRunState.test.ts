import { describe, expect, it } from 'vitest';
import type { PatchUpdateDiff } from '../../../shared/dsl/slotTypes';
import {
    clearSlotRunState,
    getSlotRunState,
    recordSlotRun,
    syncCommittedControlEvent,
    syncCommittedControlIntent,
} from '../slotRunState';

const SOURCE = "lead: $sine('c4').gain($slider('level', 0.5, 0, 1))\n";

function recordRun(): void {
    clearSlotRunState();
    recordSlotRun({
        bufferId: 'untitled-1',
        diff: {
            addedSlots: ['track:lead'],
            removedSlots: [],
            unchangedSlots: [],
            updatedSlots: [],
        },
        source: SOURCE,
    });
}

describe('slotRunState control syncs', () => {
    it('updates committed sources without counting as a run or replacing the snapshot', () => {
        recordRun();
        const recorded = getSlotRunState();
        syncCommittedControlIntent('untitled-1', {
            bufferPath: 'untitled-1',
            group: ['lead'],
            kind: 'slider',
            label: 'level',
            value: 0.75,
        });
        const synced = getSlotRunState();
        expect(synced.committedSources.get('track:lead')).toContain('0.75');
        expect(synced.runSeq).toBe(recorded.runSeq);
        expect(synced.snapshot).toBe(recorded.snapshot);
    });

    it('applies a remote control event the same way as its intent', () => {
        recordRun();
        const recorded = getSlotRunState();
        syncCommittedControlEvent('untitled-1', {
            bufferPath: 'untitled-1',
            group: ['lead'],
            kind: 'slider',
            label: 'level',
            live: false,
            value: 0.25,
        });
        const synced = getSlotRunState();
        expect(synced.committedSources.get('track:lead')).toContain('0.25');
        expect(synced.runSeq).toBe(recorded.runSeq);
    });
});

const NO_CHANGES: PatchUpdateDiff = {
    addedSlots: [],
    removedSlots: [],
    unchangedSlots: [],
    updatedSlots: [],
};
const PLAYING = "lead: $sine('e4').gain(2)";
const BROKEN = "lead: $sine('e4').gain(";

describe('recordSlotRun', () => {
    const run = (
        source: string,
        diff: Partial<PatchUpdateDiff>,
        committedSource?: string,
    ) =>
        recordSlotRun({
            bufferId: 'untitled-1',
            committedSource,
            diff: { ...NO_CHANGES, ...diff },
            source,
        });

    it('takes committed sources from the executed source when that differs from the editor', () => {
        clearSlotRunState();
        run(`${BROKEN}\n`, { updatedSlots: ['track:lead'] }, `${PLAYING}\n`);
        expect(getSlotRunState().committedSources.get('track:lead')).toContain(
            'gain(2)',
        );
    });

    it('keeps a slot the editor deleted while the executed source still plays it', () => {
        clearSlotRunState();
        run(
            "pad: $tri('c3')\n",
            { unchangedSlots: ['track:pad'] },
            `${PLAYING}\npad: $tri('c3')\n`,
        );
        expect(getSlotRunState().committedSources.has('track:lead')).toBe(true);
    });
});

describe('an EQ control sync', () => {
    const a =
        "a: $saw('c').eq({ sections: [{ type: 'bell', freq: 500, gain: 0, q: 1 }] })";
    const b =
        "b: $saw('e').eq({ sections: [{ type: 'bell', freq: 700, gain: 0, q: 1 }] })";
    const live = `${a}\n${b}\n`;
    const intent = {
        anchorOffset: live.lastIndexOf('eq('),
        bufferPath: 'untitled-1',
        kind: 'eq' as const,
        ops: [
            {
                field: 'freq' as const,
                index: 0,
                kind: 'set' as const,
                value: { text: '1200' },
            },
        ],
        target: { count: 1, list: null, listCount: 0 },
    };

    it('lands in the call at its live anchor when several calls could take it', () => {
        clearSlotRunState();
        recordSlotRun({
            bufferId: 'untitled-1',
            diff: { ...NO_CHANGES, addedSlots: ['track:a', 'track:b'] },
            source: live,
        });
        syncCommittedControlIntent('untitled-1', intent, undefined, {
            offset: intent.anchorOffset,
            source: live,
        });
        const committed = getSlotRunState().committedSources;
        expect(committed.get('track:b')).toContain('freq: 1200');
        expect(committed.get('track:a')).toContain('freq: 500');
    });
});
