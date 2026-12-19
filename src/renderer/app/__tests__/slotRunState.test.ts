import { describe, expect, it } from 'vitest';
import type { PatchUpdateDiff } from '../../../shared/dsl/slotTypes';
import {
    clearSlotRunState,
    getSlotRunState,
    recordFiredSlots,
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

const NO_CHANGES: PatchUpdateDiff = {
    addedSlots: [],
    holeSlots: [],
    pinnedDeletedSlots: [],
    removedSlots: [],
    staleSlots: [],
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

    it('keeps what a held stale slot plays as its committed source', () => {
        clearSlotRunState();
        run(`${PLAYING}\n`, { addedSlots: ['track:lead'] });
        const playing = getSlotRunState().committedSources.get('track:lead');
        expect(playing).toContain('gain(2)');

        run(`${BROKEN}\n`, { staleSlots: ['track:lead'] }, `${BROKEN}\n`);
        const state = getSlotRunState();
        expect(state.committedSources.get('track:lead')).toBe(playing);
        expect(state.runtimeStatuses.get('track:lead')).toMatchObject({
            change: 'stale',
            recordedSourceText: expect.stringContaining('gain('),
        });
    });

    it('records no committed source for a stale slot whose playing text is unknown', () => {
        clearSlotRunState();
        run(`${BROKEN}\n`, { staleSlots: ['track:lead'] });
        expect(getSlotRunState().committedSources.has('track:lead')).toBe(
            false,
        );
    });

    it('takes a stale slot from the executed source when that differs from the editor', () => {
        clearSlotRunState();
        run(`${BROKEN}\n`, { staleSlots: ['track:lead'] }, `${PLAYING}\n`);
        expect(getSlotRunState().committedSources.get('track:lead')).toContain(
            'gain(2)',
        );
    });

    it('records a hole as a status, never as committed audio', () => {
        clearSlotRunState();
        run(`${BROKEN}\n`, { holeSlots: ['track:lead'] });
        const state = getSlotRunState();
        expect(state.committedSources.has('track:lead')).toBe(false);
        expect(state.runtimeStatuses.get('track:lead')?.change).toBe('hole');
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

const TWO_TRACKS = "bass: $saw('c2')\ndrums: $tr808.kick($`x ~ x ~`)\n";
const BOTH_EDITED = "bass: $saw('d2')\ndrums: $tr808.kick($`x x x ~`)\n";

describe('slot runs whose slots fire on their own', () => {
    function recordBoth(heldSlots?: ReadonlySet<string>) {
        clearSlotRunState();
        recordSlotRun({
            bufferId: 'song.sl',
            diff: { ...NO_CHANGES, addedSlots: ['track:bass', 'track:drums'] },
            source: TWO_TRACKS,
        });
        recordSlotRun({
            bufferId: 'song.sl',
            diff: {
                ...NO_CHANGES,
                updatedSlots: ['track:bass', 'track:drums'],
            },
            heldSlots,
            source: BOTH_EDITED,
        });
    }

    it('keep a held slot at what it played before', () => {
        recordBoth(new Set(['track:bass']));
        const { committedSources } = getSlotRunState();
        expect(committedSources.get('track:bass')).toBe("bass: $saw('c2')");
        expect(committedSources.get('track:drums')).toContain('x x x ~');
    });

    it('commit a held slot once it fires', () => {
        recordBoth(new Set(['track:bass']));
        const before = getSlotRunState().runSeq;
        recordFiredSlots('song.sl', BOTH_EDITED, ['track:bass']);
        const after = getSlotRunState();
        expect(after.committedSources.get('track:bass')).toBe(
            "bass: $saw('d2')",
        );
        expect(after.runSeq).toBe(before + 1);
    });

    it('ignore fired slots of another buffer', () => {
        recordBoth(new Set(['track:bass']));
        recordFiredSlots('other.sl', BOTH_EDITED, ['track:bass']);
        expect(getSlotRunState().committedSources.get('track:bass')).toBe(
            "bass: $saw('c2')",
        );
    });
});
