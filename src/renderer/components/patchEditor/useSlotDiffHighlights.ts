import { useEffect, useSyncExternalStore } from 'react';
import type { editor } from 'monaco-editor';
import type { Monaco } from '../../hooks/useCustomMonaco';
import { getSlotRunState, subscribeSlotRunState } from '../../app/slotRunState';
import { formatPath } from '../monaco/monacoHelpers';
import './slotDiffHighlights.css';

const CHANGE_FLASH_MS = 1800;

interface UseSlotDiffHighlightsParams {
    editor: editor.IStandaloneCodeEditor | null;
    monaco: Monaco | null;
}

/**
 * Renders restrained chalk-on-slate highlights in Monaco showing what changed
 * on the latest patch update:
 * - Newly added / updated slots receive a transient 1.8s cyan-chalk accent.
 * - Stale-running / hole slots keep a muted amber-chalk accent until fixed.
 */
export function useSlotDiffHighlights({
    editor,
    monaco,
}: UseSlotDiffHighlightsParams): void {
    const runState = useSyncExternalStore(
        subscribeSlotRunState,
        getSlotRunState,
    );

    useEffect(() => {
        if (!editor || !monaco || !runState.snapshot || !runState.bufferId) {
            return;
        }
        const expectedUri = monaco.Uri.parse(
            formatPath(runState.bufferId),
        ).toString();
        const transientDecorations = editor.createDecorationsCollection([]);
        const persistentDecorations = editor.createDecorationsCollection([]);

        const applyForModel = (includeTransient: boolean) => {
            const model = editor.getModel();
            if (
                !model ||
                model.isDisposed() ||
                model.uri.toString() !== expectedUri
            ) {
                transientDecorations.clear();
                persistentDecorations.clear();
                return;
            }
            const maxLine = model.getLineCount();
            const transient: editor.IModelDeltaDecoration[] = [];
            const persistent: editor.IModelDeltaDecoration[] = [];
            for (const slot of runState.snapshot?.slots ?? []) {
                const startLine = Math.max(
                    1,
                    Math.min(slot.startLine, maxLine),
                );
                const endLine = Math.max(
                    startLine,
                    Math.min(slot.endLine, maxLine),
                );
                if (
                    includeTransient &&
                    (slot.change === 'added' || slot.change === 'updated')
                ) {
                    transient.push({
                        options: {
                            className: 'shoreline-slot-diff-updated',
                            isWholeLine: true,
                        },
                        range: new monaco.Range(startLine, 1, endLine, 1),
                    });
                } else if (slot.change === 'stale' || slot.change === 'hole') {
                    persistent.push({
                        options: {
                            className: 'shoreline-slot-diff-stale',
                            hoverMessage: slot.errorMessage
                                ? { value: slot.errorMessage }
                                : undefined,
                            isWholeLine: true,
                        },
                        range: new monaco.Range(startLine, 1, endLine, 1),
                    });
                }
            }
            transientDecorations.set(transient);
            persistentDecorations.set(persistent);
        };

        applyForModel(true);
        const swapSub = editor.onDidChangeModel(() => applyForModel(false));
        // Clear only the transient flash collection so Monaco continues tracking
        // user edits on persistent stale/hole decorations without snapping back.
        const flashTimer = setTimeout(() => {
            transientDecorations.clear();
        }, CHANGE_FLASH_MS);

        return () => {
            clearTimeout(flashTimer);
            swapSub.dispose();
            transientDecorations.clear();
            persistentDecorations.clear();
        };
    }, [editor, monaco, runState]);
}
