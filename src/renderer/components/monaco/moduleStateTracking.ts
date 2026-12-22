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
    /** CSS class for active spans (default: 'active-seq-step') */
    activeClassName?: string;
    /** Polling interval in ms (default: 50) */
    pollInterval?: number;
}

/**
 * Highlights the playing patch's steps until the returned function is called,
 * which takes the highlights and anchors with it.
 */
export function startModuleStatePolling({
    getModel,
    getModuleStates,
    stepLocations,
    activeClassName = 'active-seq-step',
    pollInterval = 50,
}: ModuleStatePollingParams): () => void {
    let shown: { anchors: PatchStepAnchors; ids: string[] } | null = null;
    // A poll in flight when the patch leaves must not draw afterwards.
    let stopped = false;
    const clearShown = () => {
        if (shown !== null) {
            const { anchors, ids } = shown;
            anchors.clear();
            if (!anchors.model.isDisposed()) {
                anchors.model.deltaDecorations(ids, []);
            }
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
            if (shown?.anchors.model !== model) {
                clearShown();
            }
            if (!model || model.isDisposed()) {
                return;
            }
            shown ??= {
                anchors: new PatchStepAnchors(model, stepLocations),
                ids: [],
            };
            const { anchors } = shown;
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
                    options: { className: activeClassName, isWholeLine: false },
                    range,
                })),
            );
        } catch {
            // Ignore polling errors
        }
    };
    void poll();
    const interval = setInterval(poll, pollInterval);

    return () => {
        stopped = true;
        clearInterval(interval);
        clearShown();
    };
}
