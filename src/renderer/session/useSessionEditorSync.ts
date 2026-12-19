import {
    useEffect,
    useEffectEvent,
    useLayoutEffect,
    useRef,
    useSyncExternalStore,
} from 'react';
import type { editor } from 'monaco-editor';
import type { RemoteCursorState } from '../../shared/sessionTypes';
import electronAPI from '../electronAPI';
import { formatPath } from '../components/monaco/monacoHelpers';
import type { Monaco } from '../hooks/useCustomMonaco';
import { RemoteCursorOverlay } from './remoteCursorOverlay';
import {
    fromSessionBufferPath,
    getSessionBridgeState,
    isInMultiplayerSession,
    modelUriToSessionBufferPath,
    setSessionUndoRedoHandler,
    subscribeSessionBridge,
} from './sessionBridge';
import { setSessionEditorBinding } from './sessionEditorBinding';
import type { YjsModelBinding } from './yjsModelBinding';
import {
    createEditorYjsBinding,
    registerBufferHooks,
    trackAllModels,
    uriToBufferId,
} from './editorYjsBinding';
import { getActiveEditor } from '../keybindings/dispatch';
import { useRemoteLockPreviewResync } from './useRemoteLockPreviewResync';
import { runYjsHistory } from './yjsUndoCommand';

const CURSOR_THROTTLE_MS = 50;

interface UseSessionEditorSyncParams {
    editor: editor.IStandaloneCodeEditor | null;
    monaco: Monaco | null;
    openFiles: readonly string[];
    /** Update React buffer content directly without triggering a local Yjs echo. */
    onRemoteBufferContent?: (absPath: string, content: string) => void;
    /** Inform `useBufferModels` that the model now holds `content`. */
    onModelSynced?: (content: string) => void;
}

/**
 * Always-on Yjs CRDT buffer binding + multiplayer session sync:
 * - Maintains a live `Y.Doc` + `Y.UndoManager` per open buffer even when solo,
 *   enabling stable `Y.RelativePosition` anchors, gesture-coalesced undo, and
 *   lossless Solo → Host transitions.
 * - While connected to a multiplayer session, attaches network sync, remote
 *   cursors (`RemoteCursorOverlay`), and throttled selection broadcasts to the
 *   same live `Y.Doc` instances without tearing down models or undo history.
 */
export function useSessionEditorSync({
    editor,
    monaco,
    openFiles,
    onRemoteBufferContent,
    onModelSynced,
}: UseSessionEditorSyncParams): void {
    const { snapshot } = useSyncExternalStore(
        subscribeSessionBridge,
        getSessionBridgeState,
    );
    const connected = snapshot.status === 'connected';

    const bindingRef = useRef<YjsModelBinding | null>(null);
    const inSessionDocKeyRef = useRef<editor.IContextKey<boolean> | null>(null);
    const idByUriRef = useRef(new Map<string, string>());
    useLayoutEffect(() => {
        if (!monaco) {
            return;
        }
        const nextMap = new Map<string, string>();
        for (const fileId of openFiles) {
            nextMap.set(
                monaco.Uri.parse(formatPath(fileId)).toString(),
                fileId,
            );
        }
        idByUriRef.current = nextMap;
    }, [monaco, openFiles]);
    const onDocChangedRef = useRef<
        ((bufferId: string, hydratedNow?: boolean) => void) | null
    >(null);

    const handleRemoteContent = useEffectEvent(
        (bufferId: string, content: string) => {
            onRemoteBufferContent?.(bufferId, content);
        },
    );

    const handleModelSynced = useEffectEvent((content: string) => {
        onModelSynced?.(content);
    });

    // Always-on Yjs CRDT lifecycle (active in both solo and multiplayer modes).
    useEffect(() => {
        if (!editor || !monaco) {
            return;
        }
        const ctxKey: editor.IContextKey<boolean> = editor.createContextKey(
            'shorelineInSessionDoc',
            false,
        );
        inSessionDocKeyRef.current = ctxKey;

        const resolveActiveBufferId = () =>
            uriToBufferId(editor.getModel()?.uri, idByUriRef.current);

        const binding = createEditorYjsBinding(editor, monaco, {
            onDocChanged: (bufferId, hydratedNow) => {
                onDocChangedRef.current?.(bufferId, hydratedNow);
            },
            onModelSynced: (content) => handleModelSynced(content),
            onRemoteContent: (bufferId, content) =>
                handleRemoteContent(bufferId, content),
        });
        bindingRef.current = binding;

        /** Undo or redo through the active buffer's doc, else Monaco's own history. */
        const runHistory = (command: 'undo' | 'redo') => {
            const bufferId = resolveActiveBufferId();
            if (
                !bufferId ||
                !runYjsHistory(editor, binding, bufferId, command)
            ) {
                editor.trigger('keyboard', command, null);
            }
        };
        const runYjsUndo = () => runHistory('undo');
        const runYjsRedo = () => runHistory('redo');

        editor.addCommand(
            monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyZ,
            runYjsUndo,
            'shorelineInSessionDoc',
        );
        editor.addCommand(
            monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyZ,
            runYjsRedo,
            'shorelineInSessionDoc',
        );
        editor.addCommand(
            monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyY,
            runYjsRedo,
            'shorelineInSessionDoc',
        );

        const unregisterBufferHooks = registerBufferHooks(
            binding,
            () => idByUriRef.current,
        );
        setSessionEditorBinding(binding);
        // The song script's editor takes undo while it has the focus.
        setSessionUndoRedoHandler((command) => {
            const target = getActiveEditor() ?? editor;
            const bufferId = uriToBufferId(
                target.getModel()?.uri,
                idByUriRef.current,
            );
            return (
                bufferId !== null &&
                runYjsHistory(target, binding, bufferId, command)
            );
        });

        const models = trackAllModels(
            monaco,
            binding,
            () => idByUriRef.current,
        );

        const attachToActiveModel = () => {
            const model = editor.getModel();
            const bufferId = model
                ? uriToBufferId(model.uri, idByUriRef.current)
                : null;
            ctxKey.set(Boolean(bufferId));
            if (model && bufferId) {
                models.track(model);
                binding.attachModel(bufferId, model);
            }
        };

        attachToActiveModel();
        const swapDisposable = editor.onDidChangeModel(attachToActiveModel);

        return () => {
            models.dispose();
            swapDisposable.dispose();
            binding.disposeAll();
            bindingRef.current = null;
            unregisterBufferHooks();
            setSessionEditorBinding(null);
            setSessionUndoRedoHandler(null);
            ctxKey.set(false);
            inSessionDocKeyRef.current = null;
        };
    }, [editor, monaco]);

    // Multiplayer session attachment, network Yjs updates, and remote cursors.
    useEffect(() => {
        const binding = bindingRef.current;
        if (!editor || !monaco || !binding || !connected) {
            onDocChangedRef.current = null;
            binding?.detachSession();
            return;
        }

        binding.attachSession();

        let emitSelectionRef: (() => void) | null = null;
        const overlay = new RemoteCursorOverlay(editor, monaco, {
            resolveRelPos: (relPath, bytes) => {
                const absPath = fromSessionBufferPath(relPath);
                return absPath ? binding.resolveRelPos(absPath, bytes) : null;
            },
        });

        onDocChangedRef.current = (bufferId, hydratedNow) => {
            const activeId = uriToBufferId(
                editor.getModel()?.uri,
                idByUriRef.current,
            );
            if (activeId === bufferId) {
                overlay.render();
                if (hydratedNow) {
                    emitSelectionRef?.();
                }
            }
        };

        const offYjs = electronAPI.session.onYjsUpdate((ev) => {
            const absPath = fromSessionBufferPath(ev.filePath);
            if (absPath) {
                binding.applyRemoteUpdate(absPath, ev.update);
            }
        });
        const offRenamed = electronAPI.session.onPathRenamed((ev) => {
            const oldAbs = fromSessionBufferPath(ev.oldPath);
            const newAbs = fromSessionBufferPath(ev.newPath);
            if (oldAbs && newAbs) {
                binding.rename(oldAbs, newAbs);
            }
        });

        // Leading + trailing throttled local cursor broadcast with RelativePositions.
        let cursorTimer: ReturnType<typeof setTimeout> | null = null;
        let lastSentAt = 0;
        let lastSentNull = false;
        let pendingPayload: RemoteCursorState | null | undefined;

        const flushCursor = () => {
            cursorTimer = null;
            if (pendingPayload === undefined) {
                return;
            }
            const payload = pendingPayload;
            pendingPayload = undefined;
            lastSentAt = performance.now();
            lastSentNull = payload === null;
            if (isInMultiplayerSession()) {
                void electronAPI.session.updateCursor(payload);
            }
        };

        const emitSelection = () => {
            const model = editor.getModel();
            const sel = editor.getSelection();
            const relPath = model
                ? modelUriToSessionBufferPath(model.uri)
                : null;
            const bufferId = model
                ? uriToBufferId(model.uri, idByUriRef.current)
                : null;
            if (!model || !sel || !relPath || !bufferId) {
                pendingPayload = undefined;
                if (cursorTimer) {
                    clearTimeout(cursorTimer);
                    cursorTimer = null;
                }
                if (!lastSentNull && isInMultiplayerSession()) {
                    lastSentNull = true;
                    void electronAPI.session.updateCursor(null);
                }
                return;
            }
            const pos = editor.getPosition() ?? sel.getPosition();
            const posOffset = model.getOffsetAt(pos);
            const payload: RemoteCursorState = {
                column: pos.column,
                filePath: relPath,
                lineNumber: pos.lineNumber,
                relPos: binding.encodeRelPos(bufferId, posOffset),
            };
            if (!sel.isEmpty()) {
                payload.selection = {
                    endColumn: sel.endColumn,
                    endLineNumber: sel.endLineNumber,
                    startColumn: sel.startColumn,
                    startLineNumber: sel.startLineNumber,
                };
                payload.selectionStartRelPos = binding.encodeRelPos(
                    bufferId,
                    model.getOffsetAt(sel.getStartPosition()),
                );
                payload.selectionEndRelPos = binding.encodeRelPos(
                    bufferId,
                    model.getOffsetAt(sel.getEndPosition()),
                );
            }
            lastSentNull = false;
            pendingPayload = payload;
            const elapsed = performance.now() - lastSentAt;
            if (elapsed >= CURSOR_THROTTLE_MS && !cursorTimer) {
                flushCursor();
            } else if (!cursorTimer) {
                cursorTimer = setTimeout(
                    flushCursor,
                    Math.max(10, CURSOR_THROTTLE_MS - elapsed),
                );
            }
        };
        emitSelectionRef = emitSelection;

        emitSelection();
        const subSel = editor.onDidChangeCursorSelection(emitSelection);
        const subCursorModel = editor.onDidChangeModel(emitSelection);

        return () => {
            emitSelectionRef = null;
            onDocChangedRef.current = null;
            if (cursorTimer) {
                clearTimeout(cursorTimer);
            }
            subSel.dispose();
            subCursorModel.dispose();
            if (!lastSentNull && isInMultiplayerSession()) {
                void electronAPI.session.updateCursor(null);
            }
            offYjs();
            offRenamed();
            overlay.dispose();
            binding.detachSession();
        };
    }, [editor, monaco, connected]);

    // Keep tracked always-on Yjs docs aligned with all open tabs (solo & multiplayer).
    useEffect(() => {
        if (!editor || !monaco || !bindingRef.current) {
            return;
        }
        bindingRef.current.syncOpenFiles(new Set(openFiles));
    }, [editor, monaco, connected, openFiles]);

    useRemoteLockPreviewResync(connected, snapshot, bindingRef);
}
