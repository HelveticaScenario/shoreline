// A run of a patch as main executes it, highlighted in an editor whose text
// has moved on from the one that ran.
import schemas from '@modular/core/schemas.json';
import type { editor } from 'monaco-editor';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { seededRandom } from '../../lang/__tests__/randomPatch';
import { slotTranspiler } from '../../lsp/__tests__/tscCompiler';
import { executeSlotSubprograms } from '../../main/dsl/slotExecutor';
import { SlotRegistry } from '../../main/dsl/slotRegistry';
import { executeResultOf } from '../../main/executeResult';
import { realTextModel } from '../app/__tests__/textModel';
import { startModuleStatePolling } from '../components/monaco/moduleStateTracking';

/**
 * Runs `source` for an editor holding `live`: at the run, as a session's
 * guests do, or once `live` replaced it, as a reloaded window does.
 */
async function ran(source: string, live: string, when: 'run' | 'reload') {
    const sub = await executeSlotSubprograms(
        source,
        schemas,
        new SlotRegistry(),
        slotTranspiler,
        {
            sampleRate: 48_000,
            ...(when === 'run' && { editorSource: live }),
        },
    );
    if (sub.status !== 'ok') {
        throw new Error(JSON.stringify(sub));
    }
    if (when === 'reload') {
        sub.remapForEditor(source);
        sub.remapForEditor(live);
    }
    return executeResultOf(
        sub.execution,
        { errors: [], moduleIdRemap: {}, queued: false, updateId: 1 },
        sub,
    );
}

/** Where the highlights in `model` are, in order. */
const highlighted = (model: editor.ITextModel) =>
    model
        .getAllDecorations()
        .filter((d) => d.options.className === 'active-seq-step')
        .map((d) => d.range)
        .sort(
            (a, b) =>
                model.getOffsetAt(a.getStartPosition()) -
                model.getOffsetAt(b.getStartPosition()),
        );

/** The text of each highlight in `model`, in order. */
const highlights = (model: editor.ITextModel) =>
    highlighted(model).map((range) => model.getValueInRange(range));

/** The text of each highlight in `model`, with the line it is on. */
const highlightsByLine = (model: editor.ITextModel) =>
    highlighted(model).map(
        (range) => `${range.startLineNumber}: ${model.getValueInRange(range)}`,
    );

const poll = () => vi.advanceTimersByTimeAsync(50);
let stop = () => {};

/** An editor holding `live` while every step of a run of `source` plays. */
async function playing(
    source: string,
    live = source,
    when: 'run' | 'reload' = 'run',
) {
    const { appliedPatch, stepLocations } = await ran(source, live, when);
    const states = Object.fromEntries(
        appliedPatch!.modules
            .filter(({ moduleType }) => moduleType === '$cycle')
            .map(({ id, params }) => {
                const { all_spans, source: text } = (
                    params as {
                        pattern: {
                            all_spans: [number, number][];
                            source: string;
                        };
                    }
                ).pattern;
                const pattern = { all_spans, source: text, spans: all_spans };
                return [id, { param_spans: { pattern } }];
            }),
    );
    const song = realTextModel(live);
    stop = startModuleStatePolling({
        getModel: () => song.model,
        getModuleStates: async () => states,
        stepLocations: stepLocations!,
    });
    await poll();
    /** Puts `text` in place of the first `was`, as one undo step. */
    const edit = async (was: string, text: string) => {
        const at = song.text().indexOf(was);
        song.model.pushStackElement();
        song.type(at, text, at + was.length);
        song.model.pushStackElement();
        await poll();
        return highlights(song.model);
    };
    const undo = async () => {
        song.undo();
        await poll();
        return highlights(song.model);
    };
    return {
        edit,
        lines: () => highlightsByLine(song.model),
        shown: highlights(song.model),
        song,
        undo,
    };
}

beforeEach(() =>
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] }),
);
afterEach(() => {
    stop();
    stop = () => {};
    vi.useRealTimers();
});

const scoped = (notes: string) => `$cycle($('${notes}')).scope()`;
const sine = (notes: string) => `$sine($cycle($('${notes}')))`;
const lines = (...statements: string[]) => statements.join('\n');

const RUN =
    'bass: $saw($cycle($("c2 e2 g2")))\nlead: $sine($cycle($("c5 d5")))';

describe.each(['run', 'reload'] as const)(
    'text that differs at the %s',
    (when) => {
        test.each([
            [
                'a format that changes quotes',
                RUN.replaceAll('"', "'"),
                ['c2', 'e2', 'g2', 'c5', 'd5'],
            ],
            [
                'one step edited',
                RUN.replace('g2', 'a2'),
                ['c2', 'e2', 'c5', 'd5'],
            ],
            [
                'a step written inside another',
                RUN.replace('e2', 'es2'),
                ['c2', 'g2', 'c5', 'd5'],
            ],
            [
                'a track that does not parse',
                RUN.replace(')))\n', '))\n'),
                ['c2', 'e2', 'g2', 'c5', 'd5'],
            ],
            [
                'tracks that changed places',
                RUN.split('\n').reverse().join('\n'),
                ['c5', 'd5', 'c2', 'e2', 'g2'],
            ],
            [
                'a track with the same notes in place of another',
                RUN.replace('bass:', 'pad:'),
                ['c5', 'd5'],
            ],
            [
                'a comment above and a mute',
                `// "c2 e2 g2"\n_${RUN}`,
                ['c2', 'e2', 'g2', 'c5', 'd5'],
            ],
        ])('%s leaves the other steps highlighted', async (_, live, steps) => {
            expect((await playing(RUN, live, when)).shown).toEqual(steps);
        });
    },
);

test('a number that takes the place of a pattern is not highlighted', async () => {
    const { shown } = await playing("a: $saw($cycle($('1')))", 'a: $saw(1)');
    expect(shown).toEqual([]);
});

describe('a step partly written as a value', () => {
    test.each([
        [
            'of a named string',
            "const o = '4'\na: $saw($cycle($(`c${o} e4`)))",
            ['c${o}', 'e4'],
        ],
        [
            'of a named number',
            'const o = 4\na: $saw($cycle($(`c${o} e4`)))',
            ['c${o}', 'e4'],
        ],
        [
            'worked out',
            'a: $saw($cycle($(`c${1 + 3} e4`)))',
            ['c${1 + 3}', 'e4'],
        ],
        [
            'inside a named template',
            "const o = '4'\nconst p = `c${o} d4`\na: $saw($cycle($(`${p} e4`)))",
            ['c${o}', 'd4', 'e4'],
        ],
        [
            'at its start',
            "const r = 'c'\na: $saw($cycle($(`g4 ${r}4 e4`)))",
            ['g4', '${r}4', 'e4'],
        ],
        [
            'as two named strings',
            "const r = 'c'\nconst o = '4'\na: $saw($cycle($(`${r}${o} e4`)))",
            ['${r}${o}', 'e4'],
        ],
        [
            'as a named string and a named number',
            "const r = 'c'\nconst o = 4\na: $saw($cycle($(`${r}${o} e4`)))",
            ['${r}${o}', 'e4'],
        ],
        [
            'as one letter of a name',
            "const n = 'c'\na: $saw($cycle($(`${n[0]}4 e4`)))",
            ['${n[0]}4', 'e4'],
        ],
        [
            'and nothing else, worked out',
            'a: $saw($cycle($(`${1 + 3} 2`)))',
            ['${1 + 3}', '2'],
        ],
        [
            'and nothing else, of a named number',
            'const n = 4\na: $saw($cycle($(`${n} 2`)))',
            ['${n}', '2'],
        ],
        [
            'before a value that starts the next step',
            "const rest = ' e4'\na: $saw($cycle($(`c4${rest}`)))",
            ['e4', 'c4'],
        ],
        [
            'beside values that give no text',
            "const no = ''\na: $saw($cycle($(`${no}c4${no} ${no}e4`)))",
            ['c4', 'e4'],
        ],
    ])('%s is highlighted', async (_, source, steps) => {
        expect((await playing(source)).shown).toEqual(steps);
    });

    test('keeps its highlight when spaces in the value change', async () => {
        const { edit } = await playing('a: $saw($cycle($(`c${1+3} e4`)))');
        expect(await edit('1+3', '1 + 3')).toEqual(['c${1 + 3}', 'e4']);
    });
});

describe('a step edited while it plays', () => {
    test.each([
        ['changed at its start', 'c2', 'd2'],
        ['changed at its end', 'c2', 'c3'],
        ['written into', 'c2', 'cs2'],
        ['typed onto its end', 'c2', 'c25'],
        ['typed onto its start', 'c2', 'bc2'],
        ['deleted', 'c2 ', ''],
    ])('%s loses its highlight until an undo', async (_, was, text) => {
        const { edit, undo } = await playing(RUN);
        expect(await edit(was, text)).toEqual(['e2', 'g2', 'c5', 'd5']);
        expect(await undo()).toEqual(['c2', 'e2', 'g2', 'c5', 'd5']);
    });

    test('stays dark when another comes to read as it did', async () => {
        const { edit } = await playing(sine('c2 g2 c2'));
        expect(await edit("c2')", "g2')")).toEqual(['c2', 'g2']);
        expect(await edit(' g2', ' c2')).toEqual(['c2']);
    });

    test('and deleted a character at a time gets its highlight back', async () => {
        const { edit, undo } = await playing(RUN);
        expect(await edit('c2 e2', '2 e2')).toEqual(['e2', 'g2', 'c5', 'd5']);
        await edit('2 e2', ' e2');
        await undo();
        expect(await undo()).toEqual(['c2', 'e2', 'g2', 'c5', 'd5']);
    });
});

describe('a file with CRLF line breaks', () => {
    test.each([
        ['', 'a: $saw($cycle($(`c4 e4\r\n  g4 b4\r\n  a4`)))'],
        [
            ' with a value in it',
            "const o = '4'\r\na: $saw($cycle($(`c${o} e4\r\n  g4 b${o}\r\n  a4`)))",
        ],
        [
            ' in a named value',
            'const p = `c4 e4\r\n  g4`\r\na: $saw($cycle($(`${p}\r\n  b4`)))',
        ],
    ])('highlights a pattern over lines%s', async (_, source) => {
        const { shown } = await playing(source);
        const withLf = await playing(source.replaceAll('\r\n', '\n'));
        expect(shown).toEqual(withLf.shown);
        expect(shown.length).toBeGreaterThan(3);
    });
});

describe('statements that call the same thing', () => {
    describe.each(['run', 'reload'] as const)('at the %s', (when) => {
        test.each([
            [
                'the first deleted',
                lines(scoped('0 1 2'), scoped('0 1 3')),
                scoped('0 1 3'),
                ['1: 0', '1: 1', '1: 3'],
            ],
            [
                'one like it put above',
                sine('c2 e2'),
                lines(sine('c2 a2'), sine('c2 e2')),
                ['2: c2', '2: e2'],
            ],
            [
                'one like it put above, and quotes changed',
                sine('c2 e2'),
                lines(sine('c2 a2'), sine('c2 e2').replaceAll("'", '"')),
                ['2: c2', '2: e2'],
            ],
            [
                'one of two edited',
                lines(sine('c2 e2'), sine('c2 g2')),
                lines(sine('c2 e2'), sine('c2 a2')),
                ['1: c2', '1: e2', '2: c2'],
            ],
            [
                'one like it put above and the first edited',
                sine('c2 e2'),
                lines(sine('c2 a2'), sine('c2 b2')),
                [],
            ],
            [
                'a copy added',
                sine('c2 e2'),
                lines(sine('c2 e2'), sine('c2 e2')),
                [],
            ],
        ])('%s', async (_, source, live, steps) => {
            expect((await playing(source, live, when)).lines()).toEqual(steps);
        });
    });

    test('a deleted one lights nothing in the one left, until an undo', async () => {
        const {
            edit,
            lines: shown,
            undo,
        } = await playing(lines(sine('c2 e2'), sine('c2 g2')));
        await edit(`${sine('c2 e2')}\n`, '');
        expect(shown()).toEqual(['1: c2', '1: g2']);
        await undo();
        expect(shown()).toEqual(['1: c2', '1: e2', '2: c2', '2: g2']);
    });

    test('one written in place of a deleted one is not highlighted', async () => {
        const { edit } = await playing(sine('c2 e2'));
        expect(await edit(sine('c2 e2'), '')).toEqual([]);
        expect(await edit('', sine('c2 a2'))).toEqual([]);
    });

    test('a copy pasted above never takes the steps of the one that plays', async () => {
        const { edit, lines: shown, undo } = await playing(scoped('0 1 2'));
        await edit('', `${scoped('0 1 2')}\n`);
        expect(shown()).toEqual(['2: 0', '2: 1', '2: 2']);
        await edit(`\n${scoped('0 1 2')}`, `\n${scoped('0 1 5')}`);
        expect(shown()).toEqual(['2: 0', '2: 1']);
        await undo();
        expect(shown()).toEqual(['2: 0', '2: 1', '2: 2']);
    });
});

describe('after a rename while it plays', () => {
    test('a deleted step gets its highlight back on an undo', async () => {
        const { edit, undo } = await playing(RUN);
        const all = ['c2', 'e2', 'g2', 'c5', 'd5'];
        expect(await edit('bass', 'pad')).toEqual(all);
        expect(await edit('c2 ', '')).toEqual(['e2', 'g2', 'c5', 'd5']);
        expect(await undo()).toEqual(all);
        await edit('c2 e2', '2 e2');
        await edit('2 e2', ' e2');
        await undo();
        expect(await undo()).toEqual(all);
    });

    test('of a const, an edit leaves the steps it does not touch', async () => {
        const { edit, undo } = await playing(
            "const o = 'c2'\na: $saw($cycle($(`${o} g2 a2 b2`)))",
        );
        const all = ['c2', 'g2', 'a2', 'b2'];
        await edit('const o', 'const q');
        expect(await edit('${o}', '${q}')).toEqual(all);
        expect(await edit('g2 a2 b2', 'g a2 b2')).toEqual(['c2', 'a2', 'b2']);
        expect(await undo()).toEqual(all);
        expect(await edit('g2 a2', 'x x')).toEqual(['c2', 'b2']);
        expect(await undo()).toEqual(all);
    });
});

test('a value used twice in a pattern gets its highlights back on an undo', async () => {
    const { edit, undo } = await playing(
        "const p = 'c2'\na: $saw($cycle($(`${p} ${p}`)))",
    );
    expect(await edit('c2', 'd2')).toEqual([]);
    expect(await undo()).toEqual(['c2', 'c2']);
});

test('random edits never light a step of another statement', async () => {
    const NOTES = ['c2', 'e2', 'g2', 'a2'];
    const NOTES_AT = "$sine($cycle($('".length;
    let lit = 0;
    for (let seed = 0; seed < 40; seed++) {
        const random = seededRandom(seed);
        const pick = <T>(from: readonly T[]) => from[random(from.length)];
        const phrase = () => [pick(NOTES), pick(NOTES), pick(NOTES)].join(' ');
        const played = [phrase(), phrase()];
        const { song, undo } = await playing(lines(...played.map(sine)));
        /** Each line's statement, with the notes it plays when it plays. */
        let patch = played.map((notes) => ({
            plays: notes as string | null,
            text: sine(notes),
        }));
        const past: (typeof patch)[] = [];
        for (let step = 0; step < 15; step++) {
            const at = random(patch.length);
            const change = random(5);
            if (change === 0) {
                const last = past.pop();
                if (last) {
                    patch = last;
                    await undo();
                }
            } else {
                past.push(patch);
                const { plays, text } = patch[at];
                const start = lines(
                    ...patch.slice(0, at).map((line) => line.text),
                    '',
                ).length;
                const put = (offset: number, was: string, now: string) =>
                    song.type(start + offset, now, start + offset + was.length);
                song.model.pushStackElement();
                if (change === 1) {
                    const added = { plays: null, text: sine(phrase()) };
                    patch = patch.toSpliced(at, 0, added);
                    put(0, '', `${added.text}\n`);
                } else if (change === 2 && at < patch.length - 1) {
                    patch = patch.toSpliced(at, 1);
                    put(0, `${text}\n`, '');
                } else if (change === 3) {
                    const quote = pick(["'", '"']);
                    put(NOTES_AT - 1, "'", quote);
                    put(NOTES_AT + 8, "'", quote);
                    const quoted = text.replace(/['"]/g, quote);
                    patch = patch.with(at, { plays, text: quoted });
                } else {
                    const note = pick(NOTES);
                    const from = NOTES_AT + 3 * random(3);
                    put(from, note, note);
                    patch = patch.with(at, {
                        plays,
                        text: text.slice(0, from) + note + text.slice(from + 2),
                    });
                }
                song.model.pushStackElement();
                await poll();
            }
            expect(song.text()).toBe(lines(...patch.map((line) => line.text)));
            // One that comes to read as another that plays may stand for it.
            const notesOf = (text: string) =>
                text.slice(NOTES_AT, NOTES_AT + 8);
            if (
                patch.some(
                    ({ plays, text }) =>
                        plays !== notesOf(text) &&
                        played.includes(notesOf(text)),
                )
            ) {
                break;
            }
            for (const range of highlighted(song.model)) {
                const { plays } = patch[range.startLineNumber - 1];
                const from = range.startColumn - 1 - NOTES_AT;
                expect(
                    plays?.slice(from, from + 2),
                    `seed ${seed}, step ${step}`,
                ).toBe(song.model.getValueInRange(range));
                lit++;
            }
        }
        stop();
    }
    expect(lit).toBeGreaterThan(1000);
});
