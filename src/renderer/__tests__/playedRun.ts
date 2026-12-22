// A run of a patch as main executes it, highlighted in an editor whose text
// has moved on from the one that ran.
import schemas from '@modular/core/schemas.json';
import type { editor } from 'monaco-editor';
import { afterEach, beforeEach, vi } from 'vitest';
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
export const highlighted = (model: editor.ITextModel) =>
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

export const poll = () => vi.advanceTimersByTimeAsync(50);
let stop = () => {};

/** An editor holding `live` while every step of a run of `source` plays. */
export async function playing(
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
    stop();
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

/** Polls on fake time in every test of a file, and ends the run after each. */
export function followRuns(): void {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    });
    afterEach(() => {
        stop();
        stop = () => {};
        vi.useRealTimers();
    });
}

export const scoped = (notes: string) => `$cycle($('${notes}')).scope()`;
export const sine = (notes: string) => `$sine($cycle($('${notes}')))`;
export const lines = (...statements: string[]) => statements.join('\n');
