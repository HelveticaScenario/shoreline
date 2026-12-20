import { useEffect, useRef, useSyncExternalStore } from 'react';
import type { editor } from 'monaco-editor';
import type { Monaco } from '../../hooks/useCustomMonaco';
import { useModuleSchemas } from '../../app/moduleSchemasStore';
import { getSlotRunState, subscribeSlotRunState } from '../../app/slotRunState';
import {
    getSessionBridgeState,
    modelUriToSessionBufferPath,
    subscribeSessionBridge,
} from '../../session/sessionBridge';
import { computeLiveBufferVisuals } from '../monaco/liveSlotStatus';
import {
    layoutDirtyHighlights,
    type DirtyHighlightGroup,
} from '../monaco/dirtyHighlightLayout';
import { tokens } from '../../design/tokens';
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
 * - Transient 1.8s flash on slots just applied by a patch update, fading out.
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
    const schemas = useModuleSchemas();
    const runStateRef = useRef(runState);
    const sessionRef = useRef(sessionSnapshot);
    const schemasRef = useRef(schemas);
    const scheduleLiveRef = useRef<(() => void) | null>(null);

    // 1. Transient flash on newly applied slots after each run. Only a new
    // run's snapshot flashes: control syncs and renames replace the state
    // object but keep its snapshot.
    const runSnapshot = runState.snapshot;
    useEffect(() => {
        const { bufferId } = getSlotRunState();
        if (!editor || !monaco || !runSnapshot || !bufferId) {
            return;
        }
        const expectedUri = monaco.Uri.parse(formatPath(bufferId)).toString();
        const transientDecorations = editor.createDecorationsCollection([]);

        const model = editor.getModel();
        if (
            model &&
            !model.isDisposed() &&
            model.uri.toString() === expectedUri
        ) {
            const maxLine = model.getLineCount();
            const transient: editor.IModelDeltaDecoration[] = [];
            for (const slot of runSnapshot.slots) {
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

        // Restarting the animation needs a style flush between removing and
        // re-adding the class, or a run during a flash would not fade again.
        const root = editor.getDomNode();
        root?.style.setProperty(
            '--shoreline-slot-flash-duration',
            `${CHANGE_FLASH_MS}ms`,
        );
        root?.classList.remove('shoreline-slot-flash');
        void root?.offsetWidth;
        root?.classList.add('shoreline-slot-flash');

        const flashTimer = setTimeout(() => {
            transientDecorations.clear();
        }, CHANGE_FLASH_MS);

        return () => {
            clearTimeout(flashTimer);
            root?.classList.remove('shoreline-slot-flash');
            transientDecorations.clear();
        };
    }, [editor, monaco, runSnapshot]);

    useEffect(() => {
        runStateRef.current = runState;
        sessionRef.current = sessionSnapshot;
        schemasRef.current = schemas;
        scheduleLiveRef.current?.();
    }, [runState, sessionSnapshot, schemas]);

    // 2. Continuous live visualization of dirty facets (self vs others),
    // broken slots, and transitively broken slots while typing.
    useEffect(() => {
        if (!editor || !monaco) {
            scheduleLiveRef.current = null;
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
                    schemas: schemasRef.current,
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
                                color: tokens.color.session.error,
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
                                color: tokens.color.palette.amber,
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

            // B. In-code dirty facet highlight + continuous outline (one color for self, one for others)
            const overviewColorFor = (group: DirtyHighlightGroup): string =>
                group === 'other'
                    ? tokens.color.session.warning
                    : group === 'unclaimed'
                      ? tokens.color.text.secondary
                      : tokens.color.session.accent;

            const { removedMarkers, segments } = layoutDirtyHighlights(
                dirtyFacets,
                maxLine,
                (line) => model.getLineMaxColumn(line),
                connected,
            );

            for (const m of removedMarkers) {
                next.push({
                    options: {
                        after: {
                            content: ` ${m.label}`,
                            inlineClassName: `shoreline-dirty-removed shoreline-dirty-removed--${m.group}`,
                        },
                        hoverMessage: { value: m.message },
                        overviewRuler: {
                            color: overviewColorFor(m.group),
                            position: monaco.editor.OverviewRulerLane.Left,
                        },
                        showIfCollapsed: true,
                        stickiness:
                            monaco.editor.TrackedRangeStickiness
                                .NeverGrowsWhenTypingAtEdges,
                    },
                    range: new monaco.Range(m.line, m.column, m.line, m.column),
                });
            }

            for (const seg of segments) {
                next.push({
                    options: {
                        className: `shoreline-dirty-span shoreline-dirty-span--${seg.group}`,
                        hoverMessage: { value: seg.message },
                        overviewRuler: {
                            color: overviewColorFor(seg.group),
                            position: monaco.editor.OverviewRulerLane.Left,
                        },
                        stickiness:
                            monaco.editor.TrackedRangeStickiness
                                .NeverGrowsWhenTypingAtEdges,
                    },
                    range: new monaco.Range(
                        seg.line,
                        seg.startColumn,
                        seg.line,
                        seg.endColumn,
                    ),
                });
            }

            liveDecorations.set(next);
        };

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
        scheduleLiveRef.current = scheduleLive;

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
            scheduleLiveRef.current = null;
            if (debounceTimer) {
                clearTimeout(debounceTimer);
            }
            modelSub?.dispose();
            swapSub.dispose();
            liveDecorations.clear();
        };
    }, [editor, monaco]);
}
