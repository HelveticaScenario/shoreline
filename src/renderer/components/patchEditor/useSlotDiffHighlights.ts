import { useEffect, useRef, useSyncExternalStore } from 'react';
import type { editor } from 'monaco-editor';
import type { Monaco } from '../../hooks/useCustomMonaco';
import { getSlotRunState, subscribeSlotRunState } from '../../app/slotRunState';
import {
    getSessionBridgeState,
    modelUriToSessionBufferPath,
    subscribeSessionBridge,
} from '../../session/sessionBridge';
import { computeLiveBufferVisuals } from '../monaco/liveSlotStatus';
import { formatPath } from '../monaco/monacoHelpers';
import './slotDiffHighlights.css';

const CHANGE_FLASH_MS = 1800;
const LIVE_REPARSE_DEBOUNCE_MS = 100;

interface UseSlotDiffHighlightsParams {
    editor: editor.IStandaloneCodeEditor | null;
    monaco: Monaco | null;
}

/**
 * Visualizes live code state directly inside the Monaco patch buffer:
 * - In-code highlight + crisp outline on every dirty expression/facet
 *   (mute/solo, inline pattern, module param, slider, EQ, keyframes, track mix):
 *   one color for edits you own (`.shoreline-dirty-span--self`) and a distinct
 *   shared color for edits owned by any other peer (`.shoreline-dirty-span--other`).
 * - Transient 1.8s flash on slots just applied by a patch update.
 * - In-code red highlight on broken slots and amber highlight + `blocked by ...`
 *   tag on transitively blocked downstream slots.
 */
export function useSlotDiffHighlights({
    editor,
    monaco,
}: UseSlotDiffHighlightsParams): void {
    const runState = useSyncExternalStore(
        subscribeSlotRunState,
        getSlotRunState,
    );
    const { snapshot: sessionSnapshot } = useSyncExternalStore(
        subscribeSessionBridge,
        getSessionBridgeState,
    );
    const runStateRef = useRef(runState);
    const sessionRef = useRef(sessionSnapshot);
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
        sessionRef.current = sessionSnapshot;
        applyLiveRef.current?.();
    }, [runState, sessionSnapshot]);

    // 2. Continuous live visualization of dirty facets (self vs others),
    // broken slots, and transitively broken slots while typing.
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
            const sess = sessionRef.current;
            const connected = sess.status === 'connected';
            const expectedUri = state.bufferId
                ? monaco.Uri.parse(formatPath(state.bufferId)).toString()
                : null;
            const isRunningBuffer =
                expectedUri !== null && model.uri.toString() === expectedUri;
            const relPath = connected
                ? modelUriToSessionBufferPath(model.uri)
                : null;
            const bufferClaims = relPath ? sess.claims?.[relPath] : undefined;

            const { dirtyFacets, slots } = computeLiveBufferVisuals(
                model.getValue(),
                {
                    claims: bufferClaims,
                    committedSources: isRunningBuffer
                        ? state.committedSources
                        : new Map(),
                    isRunningBuffer,
                    peers: connected ? sess.peers : undefined,
                    runtimeStatuses: isRunningBuffer
                        ? state.runtimeStatuses
                        : new Map(),
                    selfId: connected ? sess.selfId : null,
                },
            );

            const maxLine = model.getLineCount();
            const next: editor.IModelDeltaDecoration[] = [];

            // A. Broken & transitively broken slot highlights
            for (const v of slots) {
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
                }
            }

            // B. In-code dirty facet highlight + outline (one color for self, one color for all others)
            for (const f of dirtyFacets) {
                const startLine = Math.max(1, Math.min(f.startLine, maxLine));
                const endLine = Math.max(
                    startLine,
                    Math.min(f.endLine, maxLine),
                );
                const isOther = Boolean(f.ownerPeerId && !f.isSelf);
                const isUnclaimedInSession = connected && !f.ownerPeerId;
                const overviewColor = isOther
                    ? 'rgba(251, 146, 60, 0.8)'
                    : isUnclaimedInSession
                      ? 'rgba(148, 163, 184, 0.7)'
                      : 'rgba(56, 189, 248, 0.78)';

                if (
                    f.kind === 'removed' &&
                    startLine === endLine &&
                    f.startColumn === f.endColumn
                ) {
                    const removedClassName = isOther
                        ? 'shoreline-dirty-removed shoreline-dirty-removed--other'
                        : isUnclaimedInSession
                          ? 'shoreline-dirty-removed shoreline-dirty-removed--unclaimed'
                          : 'shoreline-dirty-removed shoreline-dirty-removed--self';
                    next.push({
                        options: {
                            after: {
                                content: ` −${f.label}`,
                                inlineClassName: removedClassName,
                            },
                            hoverMessage: { value: f.message },
                            overviewRuler: {
                                color: overviewColor,
                                position: monaco.editor.OverviewRulerLane.Left,
                            },
                            showIfCollapsed: true,
                            stickiness:
                                monaco.editor.TrackedRangeStickiness
                                    .NeverGrowsWhenTypingAtEdges,
                        },
                        range: new monaco.Range(
                            startLine,
                            f.startColumn,
                            startLine,
                            f.startColumn,
                        ),
                    });
                    continue;
                }

                const className = isOther
                    ? 'shoreline-dirty-span shoreline-dirty-span--other'
                    : isUnclaimedInSession
                      ? 'shoreline-dirty-span shoreline-dirty-span--unclaimed'
                      : 'shoreline-dirty-span shoreline-dirty-span--self';

                next.push({
                    options: {
                        className,
                        hoverMessage: { value: f.message },
                        overviewRuler: {
                            color: overviewColor,
                            position: monaco.editor.OverviewRulerLane.Left,
                        },
                        stickiness:
                            monaco.editor.TrackedRangeStickiness
                                .NeverGrowsWhenTypingAtEdges,
                    },
                    range: new monaco.Range(
                        startLine,
                        f.startColumn,
                        endLine,
                        f.endColumn,
                    ),
                });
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
            if (debounceTimer) {
                clearTimeout(debounceTimer);
                debounceTimer = null;
            }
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
