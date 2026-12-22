// A run of a patch as main executes it, highlighted in an editor whose text
// has moved on from the one that ran.
import schemas from '@modular/core/schemas.json';
import type { editor } from 'monaco-editor';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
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

/** The highlighted text in `model`, in order. */
const highlights = (model: editor.ITextModel) =>
    model
        .getAllDecorations()
        .filter((d) => d.options.className === 'active-seq-step')
        .map((d) => d.range)
        .sort(
            (a, b) =>
                model.getOffsetAt(a.getStartPosition()) -
                model.getOffsetAt(b.getStartPosition()),
        )
        .map((range) => model.getValueInRange(range));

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
    return { edit, shown: highlights(song.model), undo };
}

beforeEach(() =>
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] }),
);
afterEach(() => {
    stop();
    stop = () => {};
    vi.useRealTimers();
});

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

    test('and deleted a character at a time gets its highlight back', async () => {
        const { edit, undo } = await playing(RUN);
        expect(await edit('c2 e2', '2 e2')).toEqual(['e2', 'g2', 'c5', 'd5']);
        await edit('2 e2', ' e2');
        await undo();
        expect(await undo()).toEqual(['c2', 'e2', 'g2', 'c5', 'd5']);
    });
});
