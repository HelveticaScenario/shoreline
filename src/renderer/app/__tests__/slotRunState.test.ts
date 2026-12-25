import { beforeEach, describe, expect, it } from 'vitest';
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

const BUFFER = 'untitled-1';

/** Plays `source`, run from `bufferId`. */
const play = (source: string, bufferId = BUFFER) =>
    recordSlotRun(beginSlotRun(bufferId), { source });

beforeEach(clearSlotRunState);

/** Sets the `level` slider of `SOURCE`, as a live control edit. */
const setLevel = (value: number) =>
    syncCommittedControlIntent(BUFFER, {
        bufferPath: BUFFER,
        group: ['lead'],
        kind: 'slider',
        label: 'level',
        value,
    });

const atLevel = (value: number) => SOURCE.replace('0.5', String(value));

describe('a control that moves', () => {
    it('changes what plays without counting as a run', () => {
        play(SOURCE);
        const recorded = getSlotRunState();
        setLevel(0.75);
        expect(getSlotRunState()).toEqual({
            ...recorded,
            source: atLevel(0.75),
        });
    });

    it('does the same when another performer moves it', () => {
        play(SOURCE);
        const recorded = getSlotRunState();
        syncCommittedControlEvent(BUFFER, {
            bufferPath: BUFFER,
            group: ['lead'],
            kind: 'slider',
            label: 'level',
            live: false,
            value: 0.25,
        });
        expect(getSlotRunState()).toEqual({
            ...recorded,
            source: atLevel(0.25),
        });
    });

    it('changes nothing of a buffer that does not play', () => {
        setLevel(0.75);
        expect(getSlotRunState().source).toBeNull();
        play(SOURCE, 'other');
        setLevel(0.75);
        expect(getSlotRunState().source).toBe(SOURCE);
    });

    it('lands in the EQ it is in when there are several', () => {
        const eq = (freq: number) =>
            `.eq({ sections: [{ type: 'bell', freq: ${freq}, gain: 0, q: 1 }] })`;
        const live = `a: $saw('c')${eq(500)}\nb: $saw('e')${eq(700)}\n`;
        const offset = live.lastIndexOf('eq(');
        play(live);
        syncCommittedControlIntent(
            BUFFER,
            {
                anchorOffset: offset,
                bufferPath: BUFFER,
                kind: 'eq',
                ops: [
                    {
                        field: 'freq',
                        index: 0,
                        kind: 'set',
                        value: { text: '1200' },
                    },
                ],
                target: { count: 1, list: null, listCount: 0 },
            },
            undefined,
            { offset, source: live },
        );
        expect(getSlotRunState().source).toBe(live.replace('700', '1200'));
    });
});

describe('recordSlotRun', () => {
    it('keeps the controls moved while the run waited for its bar', () => {
        play(SOURCE);
        setLevel(0.6);
        const waiting = beginSlotRun(BUFFER);
        setLevel(0.75);
        recordSlotRun(waiting, { source: SOURCE });
        expect(getSlotRunState().source).toBe(atLevel(0.75));

        setLevel(0.9);
        play(SOURCE);
        expect(getSlotRunState().source, 'a run read after the move').toBe(
            SOURCE,
        );
    });

    it('keeps controls moved while a later, refused run compiled', () => {
        play(SOURCE);
        const waiting = beginSlotRun(BUFFER);
        const refused = beginSlotRun(BUFFER);
        setLevel(0.75);
        dropSlotRun(refused);
        recordSlotRun(waiting, { source: SOURCE });
        expect(getSlotRunState().source).toBe(atLevel(0.75));
    });

    it('follows a rename, while it waits and once it plays, without a new run', () => {
        play(SOURCE);
        const waiting = beginSlotRun(BUFFER);
        const { runSeq } = getSlotRunState();
        renameSlotRunBuffer(BUFFER, '/tmp/saved.sl');
        expect(getSlotRunState()).toMatchObject({
            bufferId: '/tmp/saved.sl',
            runSeq,
        });
        recordSlotRun(waiting, { source: SOURCE });
        expect(getSlotRunState()).toMatchObject({
            bufferId: '/tmp/saved.sl',
            runSeq: runSeq + 1,
        });

        clearSlotRunState();
        expect(getSlotRunState().bufferId).toBeNull();
    });
});

describe('the statements a run changed', () => {
    const BEFORE = "bass: $saw('c2')\nlead: $sine('e4')\nhat: $noise()\n";
    const AFTER = "bass: $saw('d2')\nlead: $sine('e4')\npad: $tri(1)\n";
    const changedIn = (source: string) =>
        changedSlotsIn(source).map(({ id }) => id);

    it('are those edited or new since the run before', () => {
        play(BEFORE);
        play(AFTER);
        expect(changedIn(AFTER)).toEqual(['track:bass', 'track:pad']);
    });

    it('leave out what only a control changed', () => {
        play(SOURCE);
        setLevel(0.75);
        play(atLevel(0.75));
        expect(changedIn(SOURCE)).toEqual([]);
    });

    it('are all of them when nothing or another buffer played', () => {
        const all = ['track:bass', 'track:lead', 'track:pad'];
        play(AFTER);
        expect(changedIn(AFTER)).toEqual(all);
        play(BEFORE, 'other');
        play(AFTER);
        expect(changedIn(AFTER)).toEqual(all);
    });

    it('are none when it played before the window loaded', () => {
        recordSlotRun(beginSlotRun(BUFFER), {
            source: AFTER,
            wasPlaying: true,
        });
        expect(changedIn(AFTER)).toEqual([]);
        expect(getSlotRunState().source).toBe(AFTER);
    });

    it('are found where the text has them now', () => {
        play(BEFORE);
        play(AFTER);
        const edited = `// intro\n\n${AFTER}`;
        expect(changedSlotsIn(edited).map(({ span }) => span.start)).toEqual([
            edited.indexOf('bass:'),
            edited.indexOf('pad:'),
        ]);
        clearSlotRunState();
        expect(changedIn(edited)).toEqual([]);
    });
});
