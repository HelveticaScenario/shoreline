// Step highlights follow the user's edits through the model's own tracked
// decorations, so the tests type into a real text model.
import type { editor } from 'monaco-editor';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { realTextModel } from '../app/__tests__/textModel';
import {
    setInterpolationResolutions,
    startModuleStatePolling,
} from '../components/monaco/moduleStateTracking';

const ACTIVE = 'active-seq-step';
type Spans = [number, number][];
type Song = ReturnType<typeof realTextModel>;

/** The highlighted steps of `model`: where each starts, and its text. */
const highlights = (model: editor.ITextModel) =>
    model
        .getAllDecorations()
        .filter((d) => d.options.className === ACTIVE)
        .map((d) => [
            model.getOffsetAt(d.range.getStartPosition()),
            model.getValueInRange(d.range),
        ]);

/** The ids of the anchors that steps are highlighted from. */
const anchors = (model: editor.ITextModel) =>
    model
        .getAllDecorations()
        .filter((d) => d.options.className !== ACTIVE)
        .map((d) => d.id);

/** The state of one module playing `source` from the literal at `literal`. */
const playing = (
    literal: { end: number; start: number },
    source: string,
    active: Spans,
    all: Spans,
) => ({
    seq1: {
        argument_spans: { pattern: literal },
        param_spans: { pattern: { all_spans: all, source, spans: active } },
    },
});

/** Polls `states` for the patch in `song`; `poll` runs one poll. */
const track = (
    song: { model: editor.ITextModel } | (() => editor.ITextModel),
    states: () => Record<string, unknown> | Promise<Record<string, unknown>>,
) => {
    const getModuleStates = vi.fn(async () => states());
    const stop = startModuleStatePolling({
        getModel: typeof song === 'function' ? song : () => song.model,
        getModuleStates,
        pollInterval: 50,
    });
    return {
        getModuleStates,
        poll: () => vi.advanceTimersByTimeAsync(50),
        stop,
    };
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
    vi.useRealTimers();
    setInterpolationResolutions(undefined);
});

describe('a pattern', () => {
    const SONG = "$cycle('0 1 4')";
    const LITERAL = { end: 14, start: 7 };
    const STEPS: Spans = [
        [0, 1],
        [2, 3],
        [4, 5],
    ];

    test('highlights the step that plays', async () => {
        const song = realTextModel(SONG);
        let active: Spans = [[0, 1]];
        const { poll, stop } = track(song, () =>
            playing(LITERAL, '0 1 4', active, STEPS),
        );
        await poll();
        expect(highlights(song.model)).toEqual([[8, '0']]);
        active = [[2, 3]];
        await poll();
        expect(highlights(song.model)).toEqual([[10, '1']]);
        stop();
    });

    test('shows no highlight on a step deleted before the patch runs again', async () => {
        const song = realTextModel(SONG);
        const { poll, stop } = track(song, () =>
            playing(LITERAL, '0 1 4', [[2, 3]], STEPS),
        );
        await poll();
        song.type(10, '', 11);
        await poll();
        expect(highlights(song.model)).toEqual([]);
        stop();
    });

    test('highlights a step deleted and typed again as wide once it runs again', async () => {
        const song = realTextModel(SONG);
        let source = '0 1 4';
        const { poll, stop } = track(song, () =>
            playing(LITERAL, source, [[2, 3]], STEPS),
        );
        await poll();
        song.type(10, '', 11);
        song.type(10, '7');
        source = '0 7 4';
        await poll();
        expect(highlights(song.model)).toEqual([[10, '7']]);
        stop();
    });

    test('highlights a step typed over with a wider one', async () => {
        const song = realTextModel(SONG);
        let state = playing(LITERAL, '0 1 4', [[0, 1]], STEPS);
        const { poll, stop } = track(song, () => state);
        await poll();
        song.type(10, '33', 11);
        state = playing(
            { end: 15, start: 7 },
            '0 33 4',
            [[2, 4]],
            [
                [0, 1],
                [2, 4],
                [5, 6],
            ],
        );
        await poll();
        expect(highlights(song.model)).toEqual([[10, '33']]);
        stop();
    });

    test('highlights steps written into a literal moved since the patch ran', async () => {
        const song = realTextModel(SONG);
        let state = playing(LITERAL, '0 1 4', [[0, 1]], STEPS);
        const { poll, stop } = track(song, () => state);
        await poll();
        song.type(0, 'x\n');
        // The engine plays what a grid wrote; the patch hasn't run since.
        song.type(10, '0 33', 15);
        state = playing(
            LITERAL,
            '0 33',
            [[2, 4]],
            [
                [0, 1],
                [2, 4],
            ],
        );
        await poll();
        expect(highlights(song.model)).toEqual([[12, '33']]);
        stop();
    });

    test('anchors steps the engine plays before the editor writes them once they are written', async () => {
        const song = realTextModel(SONG);
        let state = playing(LITERAL, '0 1 4', [[0, 1]], STEPS);
        const { poll, stop } = track(song, () => state);
        await poll();
        // The engine takes a grid's steps before the editor writes them.
        state = playing(
            LITERAL,
            '0 33',
            [[2, 4]],
            [
                [0, 1],
                [2, 4],
            ],
        );
        await poll();
        expect(highlights(song.model)).toEqual([]);
        song.type(8, '0 33', 13);
        await poll();
        expect(highlights(song.model)).toEqual([[10, '33']]);
        stop();
    });

    test('highlights steps written as a new literal in place of the old', async () => {
        const song = realTextModel(SONG);
        let state = playing(LITERAL, '0 1 4', [[0, 1]], STEPS);
        const { poll, stop } = track(song, () => state);
        await poll();
        // A grid writes steps that break across lines as a template.
        song.type(LITERAL.start, '`0 1\n4 7`', LITERAL.end);
        state = playing(
            LITERAL,
            '0 1\n4 7',
            [[6, 7]],
            [
                [0, 1],
                [2, 3],
                [4, 5],
                [6, 7],
            ],
        );
        await poll();
        expect(highlights(song.model)).toEqual([[14, '7']]);
        stop();
    });

    test('highlights steps the editor indents under their call', async () => {
        const song = realTextModel(SONG);
        let state = playing(LITERAL, '0 1 4', [[0, 1]], STEPS);
        const { poll, stop } = track(song, () => state);
        await poll();
        song.type(LITERAL.start, '`0 1\n    4 7\n  `', LITERAL.end);
        state = playing(
            LITERAL,
            '0 1\n4 7\n',
            [[6, 7]],
            [
                [0, 1],
                [2, 3],
                [4, 5],
                [6, 7],
            ],
        );
        await poll();
        expect(highlights(song.model)).toEqual([[18, '7']]);
        stop();
    });

    test('highlights steps written into an empty literal moved since the patch ran', async () => {
        const song = realTextModel("$cycle('')");
        let state = playing({ end: 9, start: 7 }, '', [], []);
        const { poll, stop } = track(song, () => state);
        await poll();
        song.type(0, 'x\n');
        song.type(10, '0 1');
        state = playing(
            { end: 9, start: 7 },
            '0 1',
            [[2, 3]],
            [
                [0, 1],
                [2, 3],
            ],
        );
        await poll();
        expect(highlights(song.model)).toEqual([[12, '1']]);
        stop();
    });

    test('highlights a pattern cut and pasted elsewhere once it runs again', async () => {
        const song = realTextModel(SONG);
        let literal = LITERAL;
        const { poll, stop } = track(song, () =>
            playing(literal, '0 1 4', [[2, 3]], STEPS),
        );
        await poll();
        song.type(7, "\n'0 1 4'", 14);
        literal = { end: 15, start: 8 };
        await poll();
        expect(highlights(song.model)).toEqual([[11, '1']]);
        stop();
    });

    test('keeps its anchors while only the playing step moves', async () => {
        const song = realTextModel(SONG);
        let active: Spans = [[0, 1]];
        const { poll, stop } = track(song, () =>
            playing(LITERAL, '0 1 4', active, STEPS),
        );
        await poll();
        const first = anchors(song.model);
        // One per step, and one on the literal.
        expect(first).toHaveLength(4);
        active = [[2, 3]];
        await poll();
        active = [[4, 5]];
        await poll();
        expect(anchors(song.model)).toEqual(first);
        stop();
    });

    test('that leaves the patch takes its anchors and highlights with it', async () => {
        const song = realTextModel(SONG);
        let states: Record<string, unknown> = playing(
            LITERAL,
            '0 1 4',
            [[0, 1]],
            STEPS,
        );
        const { poll, stop } = track(song, () => states);
        await poll();
        states = {};
        await poll();
        expect(song.model.getAllDecorations()).toEqual([]);
        stop();
    });
});

describe('the anchors of an arrangement', () => {
    const SONG = "$arrange([8, 'a b'], [8, 'c d'])";
    const FIRST = SONG.indexOf("'a b'");
    const SECOND = SONG.indexOf("'c d'");
    const STEPS: Spans = [
        [0, 1],
        [2, 3],
    ];
    /** The arrangement, playing the first step of `section`. */
    const arranged = (section: 0 | 1) => ({
        seq1: {
            argument_spans: {
                'pattern.0': { end: FIRST + 5, start: FIRST },
                'pattern.1': { end: SECOND + 5, start: SECOND },
            },
            param_spans: {
                'pattern.0': {
                    all_spans: STEPS,
                    source: 'a b',
                    spans: section === 0 ? [[0, 1]] : [],
                },
                'pattern.1': {
                    all_spans: STEPS,
                    source: 'c d',
                    spans: section === 1 ? [[0, 1]] : [],
                },
            },
        },
    });

    test('are set on the first poll, so a silent section still follows edits', async () => {
        const song = realTextModel(SONG);
        let section: 0 | 1 = 0;
        const { poll, stop } = track(song, () => arranged(section));
        await poll();
        song.type(0, '// x\n');
        section = 1;
        await poll();
        expect(highlights(song.model)).toEqual([[SECOND + 6, 'c']]);
        stop();
    });

    test('last through a restart of the polling and keep following edits', async () => {
        const song = realTextModel(SONG);
        const first = track(song, () => arranged(0));
        await first.poll();
        const before = anchors(song.model);
        first.stop();
        song.type(0, '// x\n');
        const second = track(song, () => arranged(0));
        await second.poll();
        expect(highlights(song.model)).toEqual([[FIRST + 6, 'a']]);
        expect(anchors(song.model)).toEqual(before);
        second.stop();
    });

    test('leave no highlight once stopped, even from a poll in flight', async () => {
        const song = realTextModel(SONG);
        const { getModuleStates, poll, stop } = track(song, () => arranged(0));
        await poll();
        expect(highlights(song.model)).toHaveLength(1);
        let answer = () => {};
        getModuleStates.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    answer = () => resolve(arranged(0));
                }),
        );
        await poll();
        stop();
        expect(highlights(song.model)).toEqual([]);
        answer();
        await poll();
        expect(highlights(song.model)).toEqual([]);
    });

    test('move their highlights to the new model when the running buffer changes', async () => {
        const first = realTextModel(SONG);
        const second = realTextModel(SONG);
        let running: Song = first;
        const { poll, stop } = track(
            () => running.model,
            () => arranged(0),
        );
        await poll();
        expect(highlights(first.model)).toHaveLength(1);
        running = second;
        await poll();
        expect(highlights(first.model)).toEqual([]);
        expect(highlights(second.model)).toEqual([[FIRST + 1, 'a']]);
        stop();
    });
});

describe('a template', () => {
    test('highlights steps inside the templates and literals its values name', async () => {
        const SONG =
            "const root = 'c4'; const chord = `${root} e4 g4`; $(`${chord} b4`)";
        const root = SONG.indexOf("'c4'");
        const chord = SONG.indexOf('`${root} e4 g4`');
        const template = SONG.indexOf('`${chord} b4`');
        const literal = { end: template + 13, start: template };
        setInterpolationResolutions({
            [`${literal.start}:${literal.end}`]: [
                {
                    constLiteralSpan: { end: chord + 15, start: chord },
                    evaluatedLength: 8,
                    evaluatedStart: 0,
                    nestedResolutions: [
                        {
                            constLiteralSpan: { end: root + 4, start: root },
                            evaluatedLength: 2,
                            evaluatedStart: 0,
                        },
                    ],
                },
            ],
        });
        const song = realTextModel(SONG);
        const STEPS: Spans = [
            [0, 2],
            [3, 5],
            [6, 8],
            [9, 11],
        ];
        let active: Spans = [[3, 5]];
        const { poll, stop } = track(song, () =>
            playing(literal, 'c4 e4 g4 b4', active, STEPS),
        );
        await poll();
        expect(highlights(song.model)).toEqual([[chord + 9, 'e4']]);
        active = [[0, 2]];
        await poll();
        expect(highlights(song.model)).toEqual([[root + 1, 'c4']]);
        active = [[9, 11]];
        await poll();
        expect(highlights(song.model)).toEqual([[template + 10, 'b4']]);
        stop();
    });

    test('highlights a step that starts where two values meet in the value that begins there', async () => {
        const SONG = "const a = 'c4 '; const b = 'e4'; $(`${a}${b}`)";
        const a = SONG.indexOf("'c4 '");
        const b = SONG.indexOf("'e4'");
        const template = SONG.indexOf('`${a}${b}`');
        const literal = { end: template + 10, start: template };
        setInterpolationResolutions({
            [`${literal.start}:${literal.end}`]: [
                {
                    constLiteralSpan: { end: a + 5, start: a },
                    evaluatedLength: 3,
                    evaluatedStart: 0,
                },
                {
                    constLiteralSpan: { end: b + 4, start: b },
                    evaluatedLength: 2,
                    evaluatedStart: 3,
                },
            ],
        });
        const song = realTextModel(SONG);
        const { poll, stop } = track(song, () =>
            playing(
                literal,
                'c4 e4',
                [[3, 5]],
                [
                    [0, 2],
                    [3, 5],
                ],
            ),
        );
        await poll();
        expect(highlights(song.model)).toEqual([[b + 1, 'e4']]);
        stop();
    });
});
