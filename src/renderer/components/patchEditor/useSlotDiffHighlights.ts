import { useEffect, useRef, useSyncExternalStore } from 'react';
import type { editor } from 'monaco-editor';
import type { Monaco } from '../../hooks/useCustomMonaco';
import { getSlotRunState, subscribeSlotRunState } from '../../app/slotRunState';
import { computeLiveSlotVisuals } from '../monaco/liveSlotStatus';
import { formatPath } from '../monaco/monacoHelpers';
import './slotDiffHighlights.css';

const CHANGE_FLASH_MS = 1800;
const LIVE_REPARSE_DEBOUNCE_MS = 120;

interface UseSlotDiffHighlightsParams {
    editor: editor.IStandaloneCodeEditor | null;
    monaco: Monaco | null;
}

/**
 * Visualizes live slot status directly inside the Monaco patch buffer:
 * - Transient 1.8s cyan-chalk flash on slots just applied via `Cmd+Enter`.
 * - Live dirty gutter accent on valid slots edited since the last apply.
 * - Live direct breakage highlight (coral/red) on syntax/validation/runtime errors.
 * - Live transient breakage highlight (dashed amber + inline blocker tag) on
 *   downstream slots blocked by a broken upstream `const`/group/bus/tap.
 */
export function useSlotDiffHighlights({
    editor,
    monaco,
}: UseSlotDiffHighlightsParams): void {
    const runState = useSyncExternalStore(
        subscribeSlotRunState,
        getSlotRunState,
    );
    const runStateRef = useRef(runState);
    const applyLiveRef = useRef<(() => void) | null>(null);

    // 1. Transient flash on newly applied slots after each run.
    useEffect(() => {
        if (!editor || !monaco || !runState.snapshot || !runState.bufferId) {
            return;
        }
        const expectedUri = monaco.Uri.parse(
            formatPath(runState.bufferId),
        ).toString();
        const transientDecorations = editor.createDecorationsCollection([]);

        const model = editor.getModel();
        if (
            model &&
            !model.isDisposed() &&
            model.uri.toString() === expectedUri
        ) {
            const maxLine = model.getLineCount();
            const transient: editor.IModelDeltaDecoration[] = [];
            for (const slot of runState.snapshot.slots) {
                if (slot.change !== 'added' && slot.change !== 'updated') {
                    continue;
                }
                const startLine = Math.max(
                    1,
                    Math.min(slot.startLine, maxLine),
                );
                const endLine = Math.max(
                    startLine,
                    Math.min(slot.endLine, maxLine),
                );
                transient.push({
                    options: {
                        className: 'shoreline-slot-diff-updated',
                        isWholeLine: true,
                    },
                    range: new monaco.Range(startLine, 1, endLine, 1),
                });
            }
            transientDecorations.set(transient);
        }

        const flashTimer = setTimeout(() => {
            transientDecorations.clear();
        }, CHANGE_FLASH_MS);

        return () => {
            clearTimeout(flashTimer);
            transientDecorations.clear();
        };
    }, [editor, monaco, runState]);

    useEffect(() => {
        runStateRef.current = runState;
        applyLiveRef.current?.();
    }, [runState]);

    // 2. Continuous live visualization of dirty, broken, and transiently broken
    // slots while typing and across model switches.
    useEffect(() => {
        if (!editor || !monaco) {
            applyLiveRef.current = null;
            return;
        }
        const liveDecorations = editor.createDecorationsCollection([]);

        const applyLive = () => {
            const model = editor.getModel();
            if (!model || model.isDisposed()) {
                liveDecorations.clear();
                return;
            }
            const state = runStateRef.current;
            const expectedUri = state.bufferId
                ? monaco.Uri.parse(formatPath(state.bufferId)).toString()
                : null;
            const isRunningBuffer =
                expectedUri !== null && model.uri.toString() === expectedUri;

            const visuals = computeLiveSlotVisuals(model.getValue(), {
                committedSources: isRunningBuffer
                    ? state.committedSources
                    : new Map(),
                isRunningBuffer,
                runtimeStatuses: isRunningBuffer
                    ? state.runtimeStatuses
                    : new Map(),
            });

            const maxLine = model.getLineCount();
            const next: editor.IModelDeltaDecoration[] = [];
            for (const v of visuals) {
                const startLine = Math.max(1, Math.min(v.startLine, maxLine));
                const endLine = Math.max(
                    startLine,
                    Math.min(v.endLine, maxLine),
                );
                if (v.kind === 'broken') {
                    next.push({
                        options: {
                            className: 'shoreline-slot-status-broken',
                            hoverMessage: { value: v.message },
                            isWholeLine: true,
                            overviewRuler: {
                                color: 'rgba(248, 113, 113, 0.85)',
                                position: monaco.editor.OverviewRulerLane.Right,
                            },
                        },
                        range: new monaco.Range(startLine, 1, endLine, 1),
                    });
                } else if (v.kind === 'transient_broken') {
                    next.push({
                        options: {
                            className: 'shoreline-slot-status-transient',
                            hoverMessage: { value: v.message },
                            isWholeLine: true,
                            overviewRuler: {
                                color: 'rgba(251, 191, 36, 0.8)',
                                position: monaco.editor.OverviewRulerLane.Right,
                            },
                        },
                        range: new monaco.Range(startLine, 1, endLine, 1),
                    });
                    if (v.inlineBadge) {
                        next.push({
                            options: {
                                after: {
                                    content: ` · ${v.inlineBadge}`,
                                    inlineClassName:
                                        'shoreline-slot-transient-badge',
                                },
                                showIfCollapsed: true,
                                stickiness:
                                    monaco.editor.TrackedRangeStickiness
                                        .NeverGrowsWhenTypingAtEdges,
                            },
                            range: new monaco.Range(
                                startLine,
                                v.headerEndColumn,
                                startLine,
                                v.headerEndColumn,
                            ),
                        });
                    }
                } else if (v.kind === 'dirty') {
                    next.push({
                        options: {
                            className: 'shoreline-slot-status-dirty',
                            hoverMessage: { value: v.message },
                            isWholeLine: true,
                            overviewRuler: {
                                color: 'rgba(56, 189, 248, 0.7)',
                                position: monaco.editor.OverviewRulerLane.Left,
                            },
                        },
                        range: new monaco.Range(startLine, 1, endLine, 1),
                    });
                }
            }
            liveDecorations.set(next);
        };

        applyLiveRef.current = applyLive;

        let modelSub: { dispose: () => void } | null = null;
        let debounceTimer: ReturnType<typeof setTimeout> | null = null;

        const scheduleLive = () => {
            if (debounceTimer) {
                clearTimeout(debounceTimer);
            }
            debounceTimer = setTimeout(() => {
                debounceTimer = null;
                applyLive();
            }, LIVE_REPARSE_DEBOUNCE_MS);
        };

        const bindModel = () => {
            modelSub?.dispose();
            modelSub = null;
            applyLive();
            const model = editor.getModel();
            if (!model || model.isDisposed()) {
                return;
            }
            modelSub = model.onDidChangeContent(scheduleLive);
        };

        bindModel();
        const swapSub = editor.onDidChangeModel(bindModel);

        return () => {
            applyLiveRef.current = null;
            if (debounceTimer) {
                clearTimeout(debounceTimer);
            }
            modelSub?.dispose();
            swapSub.dispose();
            liveDecorations.clear();
        };
    }, [editor, monaco]);
}
