import { describe, expect, it } from 'vitest';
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
            holeSlots: [],
            pinnedDeletedSlots: [],
            removedSlots: [],
            staleSlots: [],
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
