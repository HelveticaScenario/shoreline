// Step highlights follow the user's edits through the model's own tracked
// decorations, so the tests type into a real text model.
import type { editor } from 'monaco-editor';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { StepLocations } from '../../shared/ipcTypes';
import { highlights, realTextModel } from '../app/__tests__/textModel';
import { carryModelRanges } from '../app/modelAnchors';
import {
    carryStepAnchors,
    startModuleStatePolling,
} from '../components/monaco/moduleStateTracking';

type Spans = [number, number][];
type Song = ReturnType<typeof realTextModel>;

/** The ids of the anchors that steps are highlighted from. */
const anchors = (model: editor.ITextModel) =>
    model
        .getAllDecorations()
        .filter((d) => d.options.className !== 'active-seq-step')
        .map((d) => d.id);

/** The state of one module whose pattern plays `source`. */
const playing = (source: string, active: Spans, all: Spans) => ({
    seq1: {
        param_spans: { pattern: { all_spans: all, source, spans: active } },
    },
});

/** A run of the text `source`, whose pattern is the literal at `literal`. */
const ran = (
    source: string,
    literal: { end: number; start: number },
    interpolations: StepLocations['interpolations'] = {},
): StepLocations => ({
    interpolations,
    literals: { seq1: { pattern: literal } },
    source,
});

/** Polls `states` for the patch in `song`; `poll` runs one poll. */
const track = (
    song: { model: editor.ITextModel } | (() => editor.ITextModel),
    stepLocations: StepLocations,
    states: () => Record<string, unknown> | Promise<Record<string, unknown>>,
) => {
    const getModuleStates = vi.fn(async () => states());
    const stop = startModuleStatePolling({
        getModel: typeof song === 'function' ? song : () => song.model,
        getModuleStates,
        stepLocations,
    });
    return {
        getModuleStates,
        poll: () => vi.advanceTimersByTimeAsync(50),
        stop,
    };
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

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
        const { poll, stop } = track(song, ran(SONG, LITERAL), () =>
            playing('0 1 4', active, STEPS),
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
        const { poll, stop } = track(song, ran(SONG, LITERAL), () =>
            playing('0 1 4', [[2, 3]], STEPS),
        );
        await poll();
        song.type(10, '', 11);
        await poll();
        expect(highlights(song.model)).toEqual([]);
        stop();
    });

    test.each([
        ['deleted and typed again as wide', 10, 11, '7', [10, '7']],
        ['typed over with a wider one', 10, 11, '33', [10, '33']],
        ['cut and pasted elsewhere', 7, 14, "\n'0 1 4'", [11, '1']],
    ] as const)(
        'highlights a step %s once it runs again',
        async (_, from, to, typed, shown) => {
            const song = realTextModel(SONG);
            const first = track(song, ran(SONG, LITERAL), () =>
                playing('0 1 4', [[2, 3]], STEPS),
            );
            await first.poll();
            song.type(from, typed, to);
            await first.poll();
            expect(highlights(song.model)).not.toContainEqual([10, '1']);
            first.stop();

            const text = song.text();
            const literal = {
                end: text.lastIndexOf("'") + 1,
                start: text.indexOf("'"),
            };
            const source = text.slice(literal.start + 1, literal.end - 1);
            const steps = Array.from(
                source.matchAll(/\d+/g),
                (m): [number, number] => [m.index, m.index + m[0].length],
            );
            const second = track(song, ran(text, literal), () =>
                playing(source, [steps[1]], steps),
            );
            await second.poll();
            expect(highlights(song.model)).toEqual([shown]);
            second.stop();
        },
    );

    test('keeps its anchors while only the playing step moves', async () => {
        const song = realTextModel(SONG);
        let active: Spans = [[0, 1]];
        const { poll, stop } = track(song, ran(SONG, LITERAL), () =>
            playing('0 1 4', active, STEPS),
        );
        await poll();
        const first = anchors(song.model);
        expect(first).toHaveLength(3);
        active = [[2, 3]];
        await poll();
        active = [[4, 5]];
        await poll();
        expect(anchors(song.model)).toEqual(first);
        stop();
    });

    test('that runs again leaves no anchors of the run before', async () => {
        const song = realTextModel(SONG);
        for (let run = 0; run < 2; run++) {
            const { poll, stop } = track(song, ran(SONG, LITERAL), () =>
                playing('0 1 4', [[0, 1]], STEPS),
            );
            await poll();
            expect(anchors(song.model)).toHaveLength(3);
            stop();
            expect(highlights(song.model)).toEqual([]);
        }
    });

    test('keeps following edits in the model its buffer moves to', async () => {
        const song = realTextModel(SONG);
        const run = ran(SONG, LITERAL);
        const states = () => playing('0 1 4', [[2, 3]], STEPS);
        const first = track(song, run, states);
        await first.poll();
        // Only an anchor tells which of two copies plays.
        song.type(0, `${SONG}\n`);
        await first.poll();
        const shown = [[SONG.length + 1 + 10, '1']];
        expect(highlights(song.model)).toEqual(shown);

        const moved = realTextModel(song.text());
        carryStepAnchors(song.model, moved.model);
        carryModelRanges(song.model, moved.model);
        first.stop();
        const second = track(moved, run, states);
        await second.poll();
        expect(highlights(moved.model)).toEqual(shown);
        moved.type(0, '// x\n');
        await second.poll();
        expect(highlights(moved.model)).toEqual([
            [(shown[0][0] as number) + 5, '1'],
        ]);
        expect(anchors(song.model)).toEqual([]);
        second.stop();
    });

    test('follows a text that changed after it was run and before it plays', async () => {
        const song = realTextModel(SONG);
        song.type(0, "// '0 1 4'\n");
        song.type(song.text().indexOf('1 4', 12), '7 ');
        const { poll, stop } = track(song, ran(SONG, LITERAL), () =>
            playing('0 1 4', [[2, 3]], STEPS),
        );
        await poll();
        expect(highlights(song.model)).toEqual([
            [song.text().lastIndexOf('1'), '1'],
        ]);
        stop();
    });

    test('has no highlight while the engine still plays other text', async () => {
        const song = realTextModel(SONG);
        let source = '9 8 7';
        const { poll, stop } = track(song, ran(SONG, LITERAL), () =>
            playing(source, [[2, 3]], STEPS),
        );
        await poll();
        expect(highlights(song.model)).toEqual([]);
        source = '0 1 4';
        await poll();
        expect(highlights(song.model)).toEqual([[10, '1']]);
        stop();
    });

    test('with no place in the text has no highlight', async () => {
        const song = realTextModel(SONG);
        const { poll, stop } = track(
            song,
            { ...ran(SONG, LITERAL), literals: {} },
            () => playing('0 1 4', [[2, 3]], STEPS),
        );
        await poll();
        expect(highlights(song.model)).toEqual([]);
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
    const RAN: StepLocations = {
        interpolations: {},
        literals: {
            seq1: {
                'pattern.0': { end: FIRST + 5, start: FIRST },
                'pattern.1': { end: SECOND + 5, start: SECOND },
            },
        },
        source: SONG,
    };
    /** The arrangement, playing the first step of `section`. */
    const arranged = (section: 0 | 1) => ({
        seq1: {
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
        const { poll, stop } = track(song, RAN, () => arranged(section));
        await poll();
        // Only an anchor tells which of two copies plays.
        song.type(0, `${SONG}\n`);
        section = 1;
        await poll();
        expect(highlights(song.model)).toEqual([
            [SONG.length + 1 + SECOND + 1, 'c'],
        ]);
        stop();
    });

    test('leave no highlight once stopped, even from a poll in flight', async () => {
        const song = realTextModel(SONG);
        const { getModuleStates, poll, stop } = track(song, RAN, () =>
            arranged(0),
        );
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
            RAN,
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
        const values: StepLocations['interpolations'] = {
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
        };
        const song = realTextModel(SONG);
        const STEPS: Spans = [
            [0, 2],
            [3, 5],
            [6, 8],
            [9, 11],
        ];
        let active: Spans = [[3, 5]];
        const { poll, stop } = track(song, ran(SONG, literal, values), () =>
            playing('c4 e4 g4 b4', active, STEPS),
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
        const values: StepLocations['interpolations'] = {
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
        };
        const song = realTextModel(SONG);
        const { poll, stop } = track(song, ran(SONG, literal, values), () =>
            playing(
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
