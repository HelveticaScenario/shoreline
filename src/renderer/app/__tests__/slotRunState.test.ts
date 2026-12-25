import { describe, expect, it } from 'vitest';
import type { PatchUpdateDiff } from '../../../shared/dsl/slotTypes';
import {
    beginSlotRun,
    changedSlotsIn,
    clearSlotRunState,
    dropSlotRun,
    getSlotRunState,
    recordSlotRun,
    renameSlotRunBuffer,
    syncCommittedControlEvent,
    syncCommittedControlIntent,
} from '../slotRunState';

const SOURCE = "lead: $sine('c4').gain($slider('level', 0.5, 0, 1))\n";

const NO_CHANGES: PatchUpdateDiff = {
    addedSlots: [],
    removedSlots: [],
    unchangedSlots: [],
    updatedSlots: [],
};
const BUFFER = 'untitled-1';

const played = (source: string, diff: Partial<PatchUpdateDiff> = {}) => ({
    diff: { ...NO_CHANGES, ...diff },
    source,
});

function recordRun(): void {
    clearSlotRunState();
    recordSlotRun(
        beginSlotRun(BUFFER),
        played(SOURCE, { addedSlots: ['track:lead'] }),
    );
}

/** Sets the `level` slider of `SOURCE`, as a live control edit. */
const setLevel = (value: number) =>
    syncCommittedControlIntent(BUFFER, {
        bufferPath: BUFFER,
        group: ['lead'],
        kind: 'slider',
        label: 'level',
        value,
    });

const committedLead = () =>
    getSlotRunState().committedSources.get('track:lead');

describe('slotRunState control syncs', () => {
    it('updates committed sources without counting as a run', () => {
        recordRun();
        const recorded = getSlotRunState();
        setLevel(0.75);
        const synced = getSlotRunState();
        expect(synced.committedSources.get('track:lead')).toContain('0.75');
        expect(synced.runSeq).toBe(recorded.runSeq);
        expect(synced.changedSlotIds).toBe(recorded.changedSlotIds);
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

describe('recordSlotRun', () => {
    it('takes committed sources from the source that plays', () => {
        clearSlotRunState();
        recordSlotRun(
            beginSlotRun(BUFFER),
            played("lead: $sine('e4').gain(2)\npad: $tri('c3')\n"),
        );
        expect([...getSlotRunState().committedSources.keys()]).toEqual([
            'track:lead',
            'track:pad',
        ]);
        expect(committedLead()).toContain('gain(2)');
    });

    it('keeps the controls moved while the run waited for its bar', () => {
        recordRun();
        setLevel(0.6);
        const waiting = beginSlotRun(BUFFER);
        setLevel(0.75);
        recordSlotRun(waiting, played(SOURCE));
        expect(committedLead()).toContain("'level', 0.75");

        setLevel(0.9);
        recordSlotRun(beginSlotRun(BUFFER), played(SOURCE));
        expect(committedLead(), 'a run read after the move').toContain(
            "'level', 0.5",
        );
    });

    it('keeps controls moved while a later, refused run compiled', () => {
        recordRun();
        const waiting = beginSlotRun(BUFFER);
        const refused = beginSlotRun(BUFFER);
        setLevel(0.75);
        dropSlotRun(refused);
        recordSlotRun(waiting, played(SOURCE));
        expect(committedLead()).toContain("'level', 0.75");
    });

    it('follows a rename, while it waits and once it plays, without a new run', () => {
        recordRun();
        const waiting = beginSlotRun(BUFFER);
        const { runSeq } = getSlotRunState();
        renameSlotRunBuffer(BUFFER, '/tmp/saved.sl');
        expect(getSlotRunState()).toMatchObject({
            bufferId: '/tmp/saved.sl',
            runSeq,
        });
        recordSlotRun(waiting, played(SOURCE));
        expect(getSlotRunState()).toMatchObject({
            bufferId: '/tmp/saved.sl',
            runSeq: runSeq + 1,
        });

        clearSlotRunState();
        expect(getSlotRunState().bufferId).toBeNull();
    });
});

describe('changedSlotsIn', () => {
    it('finds the changed slots where the text has them now', () => {
        clearSlotRunState();
        const source = "bass: $saw('c2')\nlead: $sine('e4')\nhat: $noise()\n";
        recordSlotRun(
            beginSlotRun(BUFFER),
            played(source, {
                addedSlots: ['track:hat'],
                updatedSlots: ['track:bass'],
            }),
        );
        const edited = `// intro\n\n${source}`;
        expect(
            changedSlotsIn(edited).map(({ id, span }) => [id, span.start]),
        ).toEqual([
            ['track:bass', edited.indexOf('bass:')],
            ['track:hat', edited.indexOf('hat:')],
        ]);
        clearSlotRunState();
        expect(changedSlotsIn(edited)).toEqual([]);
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
        recordSlotRun(beginSlotRun(BUFFER), played(live));
        syncCommittedControlIntent('untitled-1', intent, undefined, {
            offset: intent.anchorOffset,
            source: live,
        });
        const committed = getSlotRunState().committedSources;
        expect(committed.get('track:b')).toContain('freq: 1200');
        expect(committed.get('track:a')).toContain('freq: 500');
    });
});
