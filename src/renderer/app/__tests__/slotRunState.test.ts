import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    type LiveControlAnchor,
    withControlPlaying,
} from '../../../shared/playingControls';
import type { SemanticControlIntent } from '../../../shared/sessionTypes';
import {
    beginSlotRun,
    changedSlotsIn,
    clearSlotRunState,
    dropSlotRun,
    getSlotRunState,
    playingSource,
    recordSlotRun,
    renameSlotRunBuffer,
    subscribeSlotRunState,
    syncCommittedControlEvent,
    syncCommittedControlIntent,
} from '../slotRunState';

vi.mock('../../../shared/playingControls', { spy: true });

const SOURCE = "lead: $sine('c4').gain($slider('level', 0.5, 0, 1))\n";

const BUFFER = 'untitled-1';

const begin = (source: string, bufferId = BUFFER) =>
    beginSlotRun({ bufferId, source, sourceId: bufferId });

/** Plays `source`, run from `bufferId`. */
const play = (source: string, bufferId = BUFFER) =>
    recordSlotRun(begin(source, bufferId));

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
        expect(playingSource()).toBe(atLevel(0.75));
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
        expect(playingSource()).toBe(atLevel(0.25));
        expect(getSlotRunState()).toEqual({
            ...recorded,
            source: atLevel(0.25),
        });
    });

    it('changes nothing of a buffer that does not play', () => {
        setLevel(0.75);
        expect(playingSource()).toBeNull();
        play(SOURCE, 'other');
        setLevel(0.75);
        expect(playingSource()).toBe(SOURCE);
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
        expect(playingSource()).toBe(live.replace('700', '1200'));
    });
});

describe('a drag', () => {
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());

    it('reads the patch only once it holds still', () => {
        const heard = vi.fn();
        play(SOURCE);
        const unsubscribe = subscribeSlotRunState(heard);
        vi.mocked(withControlPlaying).mockClear();
        for (let step = 1; step <= 100; step++) {
            setLevel(step / 100);
            vi.advanceTimersByTime(16);
        }
        expect(withControlPlaying).not.toHaveBeenCalled();
        expect(heard).not.toHaveBeenCalled();

        vi.runAllTimers();
        expect(withControlPlaying).toHaveBeenCalledOnce();
        expect(heard).toHaveBeenCalledOnce();
        expect(getSlotRunState().source).toBe(atLevel(1));
        unsubscribe();
    });
});

describe('recordSlotRun', () => {
    it('keeps the controls moved while the run waited for its bar', () => {
        play(SOURCE);
        setLevel(0.6);
        const waiting = begin(SOURCE);
        setLevel(0.75);
        recordSlotRun(waiting);
        expect(playingSource()).toBe(atLevel(0.75));

        setLevel(0.9);
        play(SOURCE);
        expect(playingSource(), 'a run read after the move').toBe(SOURCE);
    });

    it('keeps each level of a video track that moved while it waited', () => {
        const source = 'back: $v.osc(9).track({ x: 0, zoom: 1 })\n';
        play(source);
        const waiting = begin(source);
        for (const [level, value] of [
            ['x', 0.25],
            ['zoom', 2],
            ['x', 0.5],
        ] as const) {
            syncCommittedControlIntent(BUFFER, {
                action: { fromTrack: true, level, type: 'video', value },
                bufferPath: BUFFER,
                kind: 'mixer',
                trackKey: 'back',
            });
        }
        recordSlotRun(waiting);
        expect(playingSource()).toBe(
            'back: $v.osc(9).track({ x: 0.5, zoom: 2 })\n',
        );
    });

    it('keeps controls moved while a later, refused run compiled', () => {
        play(SOURCE);
        const waiting = begin(SOURCE);
        const refused = begin(SOURCE);
        setLevel(0.75);
        dropSlotRun(refused);
        recordSlotRun(waiting);
        expect(playingSource()).toBe(atLevel(0.75));
    });

    it('writes a control dragged while the run waited once in each patch', () => {
        play(SOURCE);
        const waiting = begin(SOURCE);
        vi.mocked(withControlPlaying).mockClear();
        for (let step = 1; step <= 100; step++) {
            setLevel(step / 100);
        }
        expect(withControlPlaying).not.toHaveBeenCalled();
        recordSlotRun(waiting);
        expect(playingSource()).toBe(atLevel(1));
        expect(withControlPlaying).toHaveBeenCalledTimes(2);
    });

    it('keeps a control dragged back to where it was while the run waited', () => {
        play(SOURCE);
        const waiting = begin(atLevel(0.9));
        [0.7, 0.6, 0.5].forEach(setLevel);
        recordSlotRun(waiting);
        expect(playingSource()).toBe(SOURCE);
    });

    it('plays a run that switches buffers as it was sent', () => {
        play(SOURCE);
        const other = begin(SOURCE, 'other');
        const back = begin(SOURCE);
        setLevel(0.75);
        recordSlotRun(other);
        expect(playingSource()).toBe(SOURCE);
        recordSlotRun(back);
        expect(playingSource()).toBe(SOURCE);
    });

    it('follows a rename, while it waits and once it plays, without a new run', () => {
        play(SOURCE);
        const waiting = begin(SOURCE);
        const { runSeq } = getSlotRunState();
        renameSlotRunBuffer(BUFFER, '/tmp/saved.sl');
        expect(getSlotRunState()).toMatchObject({
            bufferId: '/tmp/saved.sl',
            runSeq,
        });
        recordSlotRun(waiting);
        expect(getSlotRunState()).toMatchObject({
            bufferId: '/tmp/saved.sl',
            runSeq: runSeq + 1,
        });

        clearSlotRunState();
        expect(getSlotRunState().bufferId).toBeNull();
    });
});

describe('Main', () => {
    const commitLiveControl = vi.fn(async () => {});
    beforeEach(() => {
        commitLiveControl.mockClear();
        vi.stubGlobal('window', {
            electronAPI: { synthesizer: { commitLiveControl } },
        });
    });
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    /** Expects one move of `level` in `BUFFER`, to `value` at `madeAt`. */
    const expectHeard = (value: number, madeAt = expect.any(Number)) =>
        expect(commitLiveControl.mock.calls).toEqual([
            [BUFFER, expect.objectContaining({ value }), madeAt, undefined],
        ]);

    it('hears of a move before the run that starts after it', () => {
        play(SOURCE);
        setLevel(0.6);
        setLevel(0.75);
        expect(commitLiveControl).not.toHaveBeenCalled();
        begin(atLevel(0.75));
        expectHeard(0.75);
    });

    it('hears of a move once playback stops', () => {
        play(SOURCE);
        setLevel(0.75);
        clearSlotRunState();
        expectHeard(0.75);
    });

    it('hears when a move was made, not when it settled', () => {
        vi.useFakeTimers({ now: 1000 });
        play(SOURCE);
        setLevel(0.6);
        vi.advanceTimersByTime(50);
        setLevel(0.75);
        vi.runAllTimers();
        expectHeard(0.75, 1050);
    });

    it('hears which buffer a move was made in once another plays', () => {
        play(SOURCE);
        const other = begin(SOURCE, 'other');
        setLevel(0.75);
        recordSlotRun(other);
        expectHeard(0.75);
    });
});

describe('several controls that move at once', () => {
    const commitLiveControl = vi.fn(
        async (
            _sourceId: string | null,
            _intent: SemanticControlIntent,
            _madeAt: number,
            _liveAnchor?: LiveControlAnchor,
        ) => {},
    );
    /** What Main makes of `playing` by the moves it was told of. */
    const inMain = (playing: string) =>
        commitLiveControl.mock.calls.reduce(
            (text, [, intent, , liveAnchor]) =>
                withControlPlaying(text, intent, { liveAnchor }) ?? text,
            playing,
        );

    beforeEach(() => {
        vi.useFakeTimers();
        commitLiveControl.mockClear();
        vi.stubGlobal('window', {
            electronAPI: { synthesizer: { commitLiveControl } },
        });
    });
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    const eq = (gain: number) =>
        `.eq({ sections: [{ type: 'bell', freq: 500, gain: ${gain} }] })`;
    const chain = (...gains: number[]) =>
        `a: $saw('c')${gains.map((gain) => eq(gain)).join('')}\n`;
    const statements = (...gains: number[]) =>
        gains.map((gain) => `$saw('c')${eq(gain)}\n`).join('');

    /** Two performers who drag the gains of the EQs in the patch of `write`. */
    function dragging(
        write: (...gains: number[]) => string,
        ...gains: number[]
    ) {
        const now = [...gains];
        return (index: number, gain: number) => {
            const source = write(...now);
            let offset = -1;
            for (let i = 0; i <= index; i++) {
                offset = source.indexOf('eq(', offset + 1);
            }
            now[index] = gain;
            syncCommittedControlIntent(
                BUFFER,
                {
                    anchorOffset: offset,
                    anchorRelPos: [index],
                    bufferPath: BUFFER,
                    kind: 'eq',
                    ops: [
                        {
                            field: 'gain',
                            index: 0,
                            kind: 'set',
                            value: { text: String(gain) },
                        },
                    ],
                    target: { count: 1, list: null, listCount: 0 },
                },
                undefined,
                { offset, source },
            );
        };
    }

    const STEPS: [index: number, gain: number][] = [
        [0, 4],
        [1, 5],
        [0, 6],
        [1, 6],
        [0, 7],
        [1, 9],
        [0, 9],
        [1, 8],
    ];

    it.each([
        ['EQs of one sound', chain, [3, 3]],
        ['EQs that become the same', chain, [4, 5]],
        ['statements that are the same', statements, [3, 3]],
    ] as const)('each have their own place: %s', (_, write, gains) => {
        const playing = write(...gains);
        play(playing);
        const waiting = begin(playing);
        commitLiveControl.mockClear();
        const step = dragging(write, ...gains);
        for (const [i, [index, gain]] of STEPS.entries()) {
            step(index, gain);
            vi.advanceTimersByTime(16);
            // Something reads what plays halfway.
            if (i === 4) {
                expect(playingSource()).toBe(write(7, 6));
            }
        }
        vi.runAllTimers();
        expect(playingSource()).toBe(write(9, 8));
        expect(inMain(playing)).toBe(write(9, 8));
        recordSlotRun(waiting);
        expect(playingSource()).toBe(write(9, 8));
    });

    it('keep their places as one holds still before the other', () => {
        const playing = chain(3, 3);
        play(playing);
        const step = dragging(chain, 3, 3);
        step(0, 4);
        step(1, 5);
        step(0, 4);
        expect(playingSource()).toBe(chain(4, 5));
        step(1, 4);
        step(0, 6);
        vi.advanceTimersByTime(60);
        step(1, 7);
        vi.runAllTimers();
        expect(playingSource()).toBe(chain(6, 7));
        expect(inMain(playing)).toBe(chain(6, 7));
    });

    it('read the patch only as each of them starts', () => {
        play(chain(3, 3));
        const step = dragging(chain, 3, 3);
        step(0, 1);
        step(1, 1);
        step(0, 2);
        vi.mocked(withControlPlaying).mockClear();
        for (let gain = 3; gain < 50; gain++) {
            step(gain % 2, gain);
            vi.advanceTimersByTime(16);
        }
        expect(withControlPlaying).not.toHaveBeenCalled();
        vi.runAllTimers();
        expect(playingSource()).toBe(chain(48, 49));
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

    it('leave out those that only have another layout', () => {
        play(BEFORE);
        play('bass: $saw("d2")\nlead: $sine("e4")\nhat: $noise(\n)\n');
        expect(changedIn(BEFORE)).toEqual(['track:bass']);
    });

    it('leave out what only a control changed', () => {
        play(SOURCE);
        setLevel(0.75);
        play(atLevel(0.75));
        expect(changedIn(SOURCE)).toEqual([]);

        const waiting = begin(atLevel(0.75));
        setLevel(0.9);
        recordSlotRun(waiting);
        expect(changedIn(SOURCE), 'moved while the run waited').toEqual([]);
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
        recordSlotRun(begin(AFTER), true);
        expect(changedIn(AFTER)).toEqual([]);
        expect(playingSource()).toBe(AFTER);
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
