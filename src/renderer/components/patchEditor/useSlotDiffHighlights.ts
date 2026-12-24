import { useEffect, useRef, useSyncExternalStore } from 'react';
import type { editor } from 'monaco-editor';
import type { Monaco } from '../../hooks/useCustomMonaco';
import { useModuleSchemas } from '../../app/moduleSchemasStore';
import {
    changedSlotsIn,
    getSlotRunState,
    subscribeSlotRunState,
} from '../../app/slotRunState';
import {
    getSessionBridgeState,
    modelUriToSessionBufferPath,
    subscribeSessionBridge,
} from '../../session/sessionBridge';
import { computeLiveBufferVisuals } from '../monaco/liveSlotStatus';
import {
    dirtyHighlights,
    type DirtyHighlight,
    type DirtyHighlightGroup,
} from '../monaco/dirtyHighlights';
import { createRemovedSlotZones } from '../monaco/removedSlotZones';
import { tokens } from '../../design/tokens';
import { formatPath } from '../monaco/monacoHelpers';
import { rangeOfSpan } from '../monaco/positions';
import './slotDiffHighlights.css';

const CHANGE_FLASH_MS = 1800;
const LIVE_REPARSE_DEBOUNCE_MS = 100;

interface UseSlotDiffHighlightsParams {
    editor: editor.IStandaloneCodeEditor | null;
    monaco: Monaco | null;
}

/** The highlight of a statement not in the text, whose ghost has its own line. */
const withoutGhost = (highlight: DirtyHighlight): DirtyHighlight =>
    highlight.afterLine === null ? highlight : { ...highlight, ghost: null };

type Ghosted = Pick<DirtyHighlight, 'ghost' | 'range'>;

/** Whether an edit's outline goes on around its ghost, as on one line it can. */
const isJoined = ({ ghost, range }: Ghosted) =>
    ghost !== null && range.startLineNumber === range.endLineNumber;

function ghostClass({
    group,
    isRemoved,
    ...ghosted
}: Omit<DirtyHighlight, 'afterLine' | 'hover' | 'title'>): string {
    const base = `shoreline-playing-ghost shoreline-playing-ghost--${group}`;
    if (isRemoved) {
        return `${base} shoreline-playing-ghost--removed`;
    }
    const joined = isJoined(ghosted) ? ' shoreline-playing-ghost--joined' : '';
    return `${base} shoreline-playing-ghost--replaced shoreline-dirty-span shoreline-dirty-span--${group}${joined}`;
}

/**
 * Visualizes live code state directly inside the Monaco patch buffer:
 * - In-code highlight + crisp outline on every dirty expression/facet
 *   (mute/solo, inline pattern, module param, slider, EQ, keyframes, track mix):
 *   one color for edits you own (`.shoreline-dirty-span--self`) and a distinct
 *   shared color for edits owned by any other peer (`.shoreline-dirty-span--other`)
 *   and another for edits whose owner left (`.shoreline-dirty-span--orphaned`).
 * - A ghost of the code that plays until each edit is applied: at the end of the
 *   edit's outline, or struck through where nothing replaces it. A statement
 *   that is gone from the text has one on a line of its own.
 * - Transient 1.8s flash on slots just applied by a patch update, fading out.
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

    // 1. Transient flash on newly applied slots after each run, which bumps
    // `runSeq`; control syncs and renames do not, so they never flash.
    const { runSeq } = runState;
    useEffect(() => {
        const { bufferId } = getSlotRunState();
        if (!editor || !monaco || !bufferId) {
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
            transientDecorations.set(
                changedSlotsIn(model.getValue()).map(({ span }) => ({
                    options: {
                        className: 'shoreline-slot-diff-updated',
                        isWholeLine: true,
                    },
                    range: rangeOfSpan(model, span),
                })),
            );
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
    }, [editor, monaco, runSeq]);

    useEffect(() => {
        runStateRef.current = runState;
        sessionRef.current = sessionSnapshot;
        schemasRef.current = schemas;
        scheduleLiveRef.current?.();
    }, [runState, sessionSnapshot, schemas]);

    // 2. Continuous live visualization of dirty facets (self vs others) while typing.
    useEffect(() => {
        if (!editor || !monaco) {
            scheduleLiveRef.current = null;
            return;
        }
        const liveDecorations = editor.createDecorationsCollection([]);
        const removedZones = createRemovedSlotZones(editor);

        const applyLive = () => {
            const model = editor.getModel();
            if (!model || model.isDisposed()) {
                liveDecorations.clear();
                removedZones.show([]);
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

            const { dirtyFacets } = computeLiveBufferVisuals(model.getValue(), {
                caretLine: editor.getPosition()?.lineNumber,
                claims: bufferClaims,
                committedSources: isRunningBuffer
                    ? state.committedSources
                    : new Map(),
                isRunningBuffer,
                peers: connected ? sess.peers : undefined,
                schemas: schemasRef.current,
                selfId: connected ? sess.selfId : null,
            });

            // In-code dirty facet highlight + continuous outline (one color per owner group)
            const overviewColorFor = (group: DirtyHighlightGroup): string =>
                group === 'other'
                    ? tokens.color.session.warning
                    : group === 'orphaned'
                      ? tokens.color.session.orphaned
                      : group === 'unclaimed'
                        ? tokens.color.text.secondary
                        : tokens.color.session.accent;

            const highlights = dirtyHighlights(dirtyFacets, connected);
            removedZones.show(
                highlights.filter(({ afterLine }) => afterLine !== null),
            );
            liveDecorations.set(
                highlights
                    .map(withoutGhost)
                    .map(({ ghost, group, hover, isRemoved, range }) => ({
                        options: {
                            hoverMessage: { value: hover },
                            overviewRuler: {
                                color: overviewColorFor(group),
                                position: monaco.editor.OverviewRulerLane.Left,
                            },
                            // Typing at the end of an edit stays before its ghost.
                            stickiness:
                                ghost === null || isRemoved
                                    ? monaco.editor.TrackedRangeStickiness
                                          .NeverGrowsWhenTypingAtEdges
                                    : monaco.editor.TrackedRangeStickiness
                                          .GrowsOnlyWhenTypingAfter,
                            ...(isRemoved
                                ? { showIfCollapsed: true }
                                : {
                                      className: `shoreline-dirty-span shoreline-dirty-span--${group}${isJoined({ ghost, range }) ? ' shoreline-dirty-span--joined' : ''}`,
                                  }),
                            ...(ghost !== null && {
                                after: {
                                    // A space rather than padding, which would shift the caret.
                                    content: isRemoved ? ghost : ` ← ${ghost}`,
                                    cursorStops:
                                        monaco.editor.InjectedTextCursorStops
                                            .Left,
                                    inlineClassName: ghostClass({
                                        ghost,
                                        group,
                                        isRemoved,
                                        range,
                                    }),
                                    inlineClassNameAffectsLetterSpacing: true,
                                },
                            }),
                        },
                        range,
                    })),
            );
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
            removedZones.reset();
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
            removedZones.show([]);
        };
    }, [editor, monaco]);
}
