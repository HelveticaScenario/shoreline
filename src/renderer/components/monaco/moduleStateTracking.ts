/**
 * Highlights the steps the playing patch's patterns are on: the engine says on
 * every poll which steps play, and `stepAnchors.ts` where they are in the code.
 */

import type { editor } from 'monaco-editor';
import type { StepLocations } from '../../../shared/ipcTypes';
import { PatchStepAnchors, type PlayingSteps } from './stepAnchors';

interface ModuleStateWithSpans {
    param_spans?: Record<string, PlayingSteps>;
}

interface ModuleStatePollingParams {
    /**
     * The model of the buffer whose patch is playing, read on each poll; null
     * while it has none. Highlights go on this model whether or not an editor
     * shows it.
     */
    getModel: () => editor.ITextModel | null;
    getModuleStates: () => Promise<Record<string, unknown>>;
    /** Where the playing patch's steps are written. */
    stepLocations: StepLocations;
}

const POLL_INTERVAL_MS = 50;

/**
 * The anchors of the last run highlighted in each model. They outlast the
 * polling, which starts again when the buffer's path changes.
 */
const anchorsByModel = new WeakMap<editor.ITextModel, PatchStepAnchors>();

function anchorsFor(
    model: editor.ITextModel,
    locations: StepLocations,
): PatchStepAnchors {
    const last = anchorsByModel.get(model);
    if (last?.locations === locations) {
        return last;
    }
    last?.clear();
    const anchors = new PatchStepAnchors(model, locations);
    anchorsByModel.set(model, anchors);
    return anchors;
}

/** Keeps the highlights' anchors of `from` for `to`, the model its buffer
 *  has once its path changes. */
export function carryStepAnchors(
    from: editor.ITextModel,
    to: editor.ITextModel,
): void {
    const anchors = anchorsByModel.get(from);
    anchorsByModel.delete(from);
    if (anchors) {
        anchors.moveTo(to);
        anchorsByModel.set(to, anchors);
    } else {
        anchorsByModel.delete(to);
    }
}

/** Highlights the playing patch's steps until the returned function is called. */
export function startModuleStatePolling({
    getModel,
    getModuleStates,
    stepLocations,
}: ModuleStatePollingParams): () => void {
    let shown: { model: editor.ITextModel; ids: string[] } | null = null;
    // A poll in flight when the patch leaves must not draw afterwards.
    let stopped = false;
    const clearShown = () => {
        if (shown !== null && !shown.model.isDisposed()) {
            shown.model.deltaDecorations(shown.ids, []);
        }
        shown = null;
    };

    const poll = async () => {
        try {
            const states = await getModuleStates();
            if (stopped) {
                return;
            }
            const model = getModel();
            if (shown?.model !== model) {
                clearShown();
            }
            if (!model || model.isDisposed()) {
                return;
            }
            shown ??= { ids: [], model };
            const anchors = anchorsFor(model, stepLocations);
            // Every pattern is anchored on the first poll, one that is silent
            // yet too, so that they all follow the user's edits from then on.
            const playing = Object.entries(states).flatMap(([id, state]) =>
                Object.entries(
                    (state as ModuleStateWithSpans | null)?.param_spans ?? {},
                ).flatMap(([param, info]) => anchors.playing(id, param, info)),
            );
            shown.ids = model.deltaDecorations(
                shown.ids,
                playing.map((range) => ({
                    options: {
                        className: 'active-seq-step',
                        isWholeLine: false,
                    },
                    range,
                })),
            );
        } catch {
            // Ignore polling errors
        }
    };
    void poll();
    const interval = setInterval(poll, POLL_INTERVAL_MS);

    return () => {
        stopped = true;
        clearInterval(interval);
        clearShown();
    };
}
