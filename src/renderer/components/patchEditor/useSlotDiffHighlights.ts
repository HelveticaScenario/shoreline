import { useEffect, useRef, useSyncExternalStore } from 'react';
import type { editor } from 'monaco-editor';
import type { Monaco } from '../../hooks/useCustomMonaco';
import { CONTROL_SETTLE_MS, isControlWriting } from '../../app/controlWrites';
import { useModuleSchemas } from '../../app/moduleSchemasStore';
import {
    changedSlotsIn,
    getSlotRunState,
    playingSource,
    type SlotRunState,
    subscribeSlotRunState,
} from '../../app/slotRunState';
import {
    getSessionBridgeState,
    modelUriToSessionBufferPath,
    subscribeSessionBridge,
} from '../../session/sessionBridge';
import { computeLiveBufferVisuals } from '../monaco/liveSlotStatus';
import { dirtyHighlights } from '../monaco/dirtyHighlights';
import { createDirtyMarks } from '../monaco/dirtyMarks';
import { formatPath } from '../monaco/monacoHelpers';
import { rangeOfSpan } from '../monaco/positions';

const CHANGE_FLASH_MS = 1800;
/** How soon after a change the marks follow it, and how often while changes go on. */
const LIVE_REPARSE_MS = 100;

interface UseSlotDiffHighlightsParams {
    editor: editor.IStandaloneCodeEditor | null;
    monaco: Monaco | null;
    /** Whether edits have ghosts of the code that plays. */
    showPlayingCode: boolean;
}

/** Whether an edit can have moved lines up or down. */
const movesLines = ({ changes }: editor.IModelContentChangedEvent): boolean =>
    changes.some(
        ({ range, text }) =>
            range.startLineNumber !== range.endLineNumber ||
            /[\r\n]/.test(text),
    );

/**
 * Visualizes live code state directly inside the Monaco patch buffer:
 * - An outline around each edit that does not play yet (mute/solo, inline
 *   pattern, module param, slider, EQ, keyframes, track mix), in the color of
 *   its `DirtyHighlightGroup`: yours, any other peer's, one whose owner left, or
 *   one whose owner is not known.
 * - A ghost of the code that plays until each edit is applied: at the end of the
 *   edit's outline, or struck through where nothing replaces it. A statement
 *   that is gone from the text has one on a line of its own. Without
 *   `showPlayingCode` there are none, and only hovering an outline tells.
 * - Transient 1.8s flash on slots just applied by a patch update, fading out.
 *
 * While a statement does not parse, what is marked in it stays marked until it
 * is what plays.
 */
export function useSlotDiffHighlights({
    editor,
    monaco,
    showPlayingCode,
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
    /** What played at the last pass. */
    const markedRef = useRef<SlotRunState | null>(null);
    const sessionRef = useRef(sessionSnapshot);
    const schemasRef = useRef(schemas);
    const showPlayingCodeRef = useRef(showPlayingCode);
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
        sessionRef.current = sessionSnapshot;
        schemasRef.current = schemas;
        showPlayingCodeRef.current = showPlayingCode;
        scheduleLiveRef.current?.();
    }, [sessionSnapshot, schemas, showPlayingCode]);

    // A pass writes the control moves until then in what plays. Another pass for
    // that would find the next moves of a drag, and so on.
    useEffect(() => {
        if (runState !== markedRef.current) {
            scheduleLiveRef.current?.();
        }
    }, [runState]);

    // 2. Continuous live visualization of dirty facets (self vs others) while typing.
    useEffect(() => {
        if (!editor || !monaco) {
            scheduleLiveRef.current = null;
            return;
        }
        const marks = createDirtyMarks(editor, monaco);
        let timer: ReturnType<typeof setTimeout> | null = null;
        let stillTimer: ReturnType<typeof setTimeout> | undefined;

        /** Marks the text, which `isUndrawn` while it is yet to be on screen. */
        const applyLive = (isUndrawn: boolean) => {
            clearTimeout(stillTimer);
            if (timer) {
                clearTimeout(timer);
                timer = null;
            }
            const model = editor.getModel();
            const { bufferId } = getSlotRunState();
            const playing =
                model &&
                !model.isDisposed() &&
                bufferId !== null &&
                model.uri.toString() ===
                    monaco.Uri.parse(formatPath(bufferId)).toString()
                    ? playingSource()
                    : null;
            markedRef.current = getSlotRunState();
            if (!model || playing === null) {
                marks.clear();
                return;
            }
            const sess = sessionRef.current;
            const sharedPath =
                sess.status === 'connected'
                    ? modelUriToSessionBufferPath(model.uri)
                    : null;
            const caretLine = editor.getPosition()?.lineNumber;
            const dirtyFacets = computeLiveBufferVisuals(model.getValue(), {
                caretLine,
                claims: sharedPath ? sess.claims?.[sharedPath] : undefined,
                marks: marks.placed(),
                peers: sess.peers,
                playing,
                schemas: schemasRef.current,
                selfId: sess.selfId,
                shownAt: marks.removedLines(),
            });
            marks.show(
                dirtyHighlights(dirtyFacets, sharedPath !== null),
                isUndrawn ? null : caretLine,
                showPlayingCodeRef.current,
            );
        };

        const scheduleLive = () => {
            if (timer === null) {
                timer = setTimeout(() => applyLive(false), LIVE_REPARSE_MS);
            }
        };
        scheduleLiveRef.current = scheduleLive;

        // A pass reads both texts whole, which would hold up a drag.
        const scheduleOnceStill = () => {
            clearTimeout(stillTimer);
            stillTimer = setTimeout(scheduleLive, CONTROL_SETTLE_MS);
        };

        applyLive(true);
        const subscriptions = [
            editor.onDidChangeModel(() => {
                marks.reset();
                applyLive(true);
            }),
            // The editor tells of an edit before it draws it, so no line that
            // the edit moved is seen to move again for a ghost.
            editor.onDidChangeModelContent((event) => {
                if (movesLines(event)) {
                    applyLive(true);
                    if (isControlWriting()) {
                        // What it wrote plays, but is told of only after this.
                        scheduleLive();
                    }
                } else if (isControlWriting()) {
                    scheduleOnceStill();
                } else {
                    scheduleLive();
                }
            }),
        ];

        return () => {
            scheduleLiveRef.current = null;
            clearTimeout(stillTimer);
            if (timer) {
                clearTimeout(timer);
            }
            subscriptions.forEach((each) => each.dispose());
            marks.clear();
        };
    }, [editor, monaco]);
}
