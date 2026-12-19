import { describe, expect, it } from 'vitest';
import type { DSLExecuteResult } from '../../../../shared/ipcTypes';
import type { SlotStatusEntry } from '../../../../shared/dsl/slotTypes';
import { slotRunOutcome } from '../slotRunOutcome';

const PLAYED = {
    slotDiff: {
        addedSlots: ['track:bass'],
        holeSlots: [],
        pinnedDeletedSlots: [],
        removedSlots: [],
        staleSlots: [],
        unchangedSlots: [],
        updatedSlots: [],
    },
    success: true,
} as unknown as DSLExecuteResult;

const status = (
    id: string,
    s: SlotStatusEntry['status'],
    reason?: SlotStatusEntry['reason'],
): SlotStatusEntry => ({
    id,
    kind: 'track',
    message: `${id} broke`,
    name: null,
    reason,
    status: s,
});

const outcome = (
    result: DSLExecuteResult,
    session: Partial<Parameters<typeof slotRunOutcome>[1]> = {},
) =>
    slotRunOutcome(result, { bufferId: 'song.sl', code: 'played', ...session });

describe('slotRunOutcome', () => {
    it('shows no error and records the run when every slot applied', () => {
        const { failure, slotRun } = outcome(PLAYED);
        expect(failure).toBeNull();
        expect(slotRun).toMatchObject({
            committedSource: 'played',
            diff: PLAYED.slotDiff,
            source: 'played',
        });
    });

    it('records the editor text beside the executed text', () => {
        const { slotRun } = outcome(PLAYED, { editorSource: 'typed' });
        expect(slotRun.committedSource).toBe('played');
        expect(slotRun.source).toBe('typed');
    });

    it("names the errored slots of the run's own partial update", () => {
        const { failure } = outcome({
            ...PLAYED,
            partial: true,
            slotErrors: [
                { message: 'bad gain', name: 'bass', slotId: 'track:bass' },
            ],
        } as DSLExecuteResult);
        expect(failure).toBe(
            'Partial update applied — holding previous audio for errored slots:\nbass: bad gain',
        );
    });

    it("names the Host's broken slots with their messages, skipping unclaimed ones", () => {
        const { failure, slotRun } = outcome(PLAYED, {
            sessionSlotStatuses: [
                status('track:lead', 'stale_running', 'runtime_error'),
                status('track:pad', 'hole', 'unclaimed'),
            ],
        });
        expect(failure).toBe(
            'Partial session update applied — skipped errored slots:\nlead: track:lead broke',
        );
        expect(slotRun.statuses?.map((s) => s.id)).toEqual(['track:lead']);
    });

    it("lists the Host's held slots when it sends no statuses for them", () => {
        const { failure, slotRun } = outcome(PLAYED, {
            sessionHoleSlots: ['track:pad'],
            sessionStaleSlots: ['track:lead'],
        });
        expect(failure).toBe(
            'Partial session update applied — skipped errored slots: lead, pad',
        );
        expect(slotRun.diff).toMatchObject({
            addedSlots: ['track:bass'],
            holeSlots: ['track:pad'],
            staleSlots: ['track:lead'],
        });
    });

    it('shows no error when the only held slots are unclaimed', () => {
        const { failure } = outcome(PLAYED, {
            sessionSlotStatuses: [status('track:pad', 'hole', 'unclaimed')],
        });
        expect(failure).toBeNull();
    });
});
