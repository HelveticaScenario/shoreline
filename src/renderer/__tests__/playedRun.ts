// A run of a patch as main executes it, highlighted in an editor whose text
// has moved on from the one that ran.
import schemas from '@modular/core/schemas.json';
import type { editor } from 'monaco-editor';
import { afterEach, beforeEach, vi } from 'vitest';
import { slotTranspiler } from '../../lsp/__tests__/tscCompiler';
import { executeSlotSubprograms } from '../../main/dsl/slotExecutor';
import { SlotRegistry } from '../../main/dsl/slotRegistry';
import { executeResultOf } from '../../main/executeResult';
import { highlights, realTextModel } from '../app/__tests__/textModel';
import { startModuleStatePolling } from '../components/monaco/moduleStateTracking';

/** Runs `source` for an editor holding `live`. */
async function ran(source: string, live: string) {
    const sub = await executeSlotSubprograms(
        source,
        schemas,
        new SlotRegistry(),
        slotTranspiler,
        { editorSource: live, sampleRate: 48_000 },
    );
    if (sub.status !== 'ok') {
        throw new Error(JSON.stringify(sub));
    }
    return executeResultOf(
        sub.execution,
        { errors: [], moduleIdRemap: {}, queued: false, updateId: 1 },
        sub,
    );
}

/** The text of each highlight in `model`, in order. */
const highlightedTexts = (model: editor.ITextModel) =>
    highlights(model).map(([, text]) => text);

/** The text of each highlight in `model`, with the line it is on. */
const highlightsByLine = (model: editor.ITextModel) =>
    highlights(model).map(
        ([offset, text]) =>
            `${model.getPositionAt(offset).lineNumber}: ${text}`,
    );

export const poll = () => vi.advanceTimersByTimeAsync(50);
let stop = () => {};

/** An editor holding `live` while every step of a run of `source` plays. */
export async function playing(source: string, live = source) {
    const { appliedPatch, stepLocations } = await ran(source, live);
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
    /**
     * Puts each text in place of the first of what is paired with it, as one
     * undo step and between two polls.
     */
    const editAll = async (...changes: [was: string, text: string][]) => {
        song.model.pushStackElement();
        for (const [was, text] of changes) {
            const at = song.text().indexOf(was);
            song.type(at, text, at + was.length);
        }
        song.model.pushStackElement();
        await poll();
        return highlightedTexts(song.model);
    };
    const edit = (was: string, text: string) => editAll([was, text]);
    /** Types `text` in front of the first `before`, polling at every key. */
    const typeBefore = async (before: string, text: string) => {
        const at = song.text().indexOf(before);
        for (let i = 0; i < text.length; i++) {
            song.type(at + i, text[i]);
            await poll();
        }
        return highlightedTexts(song.model);
    };
    const undo = async () => {
        song.undo();
        await poll();
        return highlightedTexts(song.model);
    };
    return {
        edit,
        editAll,
        lines: () => highlightsByLine(song.model),
        shown: highlightedTexts(song.model),
        song,
        typeBefore,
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
