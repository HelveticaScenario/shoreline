import { useEffect, useEffectEvent, useRef, useSyncExternalStore } from 'react';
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
    setSessionApplyingRemote,
    setSessionRelPosEncoder,
    setSessionUndoRedoHandler,
    subscribeSessionBridge,
    toSessionBufferPath,
} from './sessionBridge';
import { YjsModelBinding } from './yjsModelBinding';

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
 * Bridges Monaco with the active multiplayer session:
 * - Delegates Yjs CRDT synchronization and per-user `Y.UndoManager` undo/redo to `YjsModelBinding`.
 * - Delegates remote carets, selections, and auto-flipping name badges to `RemoteCursorOverlay`.
 * - Broadcasts leading+trailing throttled local cursor/selection with `Y.RelativePosition` anchors.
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

    const handleRemoteContent = useEffectEvent(
        (relPath: string, content: string) => {
            const absPath = fromSessionBufferPath(relPath);
            if (absPath) {
                onRemoteBufferContent?.(absPath, content);
            }
        },
    );

    const handleModelSynced = useEffectEvent((content: string) => {
        onModelSynced?.(content);
    });

    // Register Monaco Cmd+Z / Cmd+Shift+Z / Cmd+Y commands ONCE per editor,
    // gated by the `shorelineInSessionDoc` context key so non-session files use
    // Monaco's native undo stack untouched.
    useEffect(() => {
        if (!editor || !monaco) {
            return;
        }
        const ctxKey = editor.createContextKey('shorelineInSessionDoc', false);
        inSessionDocKeyRef.current = ctxKey;

        const runYjsUndo = () => {
            const rel = modelUriToSessionBufferPath(editor.getModel()?.uri);
            if (rel && bindingRef.current) {
                bindingRef.current.undo(rel);
            }
        };
        const runYjsRedo = () => {
            const rel = modelUriToSessionBufferPath(editor.getModel()?.uri);
            if (rel && bindingRef.current) {
                bindingRef.current.redo(rel);
            }
        };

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

        return () => {
            ctxKey.set(false);
            inSessionDocKeyRef.current = null;
        };
    }, [editor, monaco]);

    // Lifecycle of `YjsModelBinding` + `RemoteCursorOverlay` while connected.
    useEffect(() => {
        if (!editor || !monaco || !connected) {
            inSessionDocKeyRef.current?.set(false);
            setSessionRelPosEncoder(null);
            return;
        }

        let overlay: RemoteCursorOverlay | null = null;
        let emitSelectionRef: (() => void) | null = null;

        const binding = new YjsModelBinding({
            closeFile: (rel) => {
                void electronAPI.session.closeFile(rel);
            },
            eolLf: monaco.editor.EndOfLineSequence.LF,
            getDocState: (rel) => electronAPI.session.getDocState(rel),
            getModel: (rel) => {
                const absPath = fromSessionBufferPath(rel);
                if (!absPath) {
                    return null;
                }
                const m = monaco.editor.getModel(
                    monaco.Uri.parse(formatPath(absPath)),
                );
                return m && !m.isDisposed() ? m : null;
            },
            isActiveModel: (model) => editor.getModel() === model,
            isConnected: isInMultiplayerSession,
            onApplyingRemoteChange: setSessionApplyingRemote,
            onDocChanged: (relPath, hydratedNow) => {
                const activeRel = modelUriToSessionBufferPath(
                    editor.getModel()?.uri,
                );
                if (activeRel === relPath) {
                    overlay?.render();
                    if (hydratedNow) {
                        emitSelectionRef?.();
                    }
                }
            },
            onModelSynced: (content) => handleModelSynced(content),
            onRemoteContent: (rel, content) =>
                handleRemoteContent(rel, content),
            openFile: (rel) => electronAPI.session.openFile(rel),
            sendUpdate: (rel, update) => {
                void electronAPI.session.applyYjsUpdate(rel, update);
            },
        });
        bindingRef.current = binding;
        setSessionRelPosEncoder((rel, offset) =>
            binding.encodeRelPos(rel, offset),
        );
        setSessionUndoRedoHandler((command) => {
            const rel = modelUriToSessionBufferPath(editor.getModel()?.uri);
            if (!rel) {
                return false;
            }
            if (command === 'undo') {
                binding.undo(rel);
            } else {
                binding.redo(rel);
            }
            return true;
        });

        overlay = new RemoteCursorOverlay(editor, monaco, binding);

        let modelDisposable: { dispose: () => void } | null = null;
        const attachToActiveModel = () => {
            modelDisposable?.dispose();
            modelDisposable = null;
            const model = editor.getModel();
            const relPath = model
                ? modelUriToSessionBufferPath(model.uri)
                : null;
            inSessionDocKeyRef.current?.set(Boolean(relPath));
            if (!model) {
                return;
            }
            if (relPath) {
                binding.attachModel(relPath, model);
            }
            modelDisposable = model.onDidChangeContent((event) => {
                const targetRel = modelUriToSessionBufferPath(model.uri);
                if (!targetRel) {
                    return;
                }
                binding.applyLocalChanges(targetRel, event.changes);
            });
        };

        attachToActiveModel();
        const swapDisposable = editor.onDidChangeModel(attachToActiveModel);
        const offYjs = electronAPI.session.onYjsUpdate((ev) => {
            binding.applyRemoteUpdate(ev.filePath, ev.update);
        });
        const offRenamed = electronAPI.session.onPathRenamed((ev) => {
            binding.rename(ev.oldPath, ev.newPath);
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
            if (!model || !sel || !relPath) {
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
                relPos: binding.encodeRelPos(relPath, posOffset),
            };
            if (!sel.isEmpty()) {
                payload.selection = {
                    endColumn: sel.endColumn,
                    endLineNumber: sel.endLineNumber,
                    startColumn: sel.startColumn,
                    startLineNumber: sel.startLineNumber,
                };
                payload.selectionStartRelPos = binding.encodeRelPos(
                    relPath,
                    model.getOffsetAt(sel.getStartPosition()),
                );
                payload.selectionEndRelPos = binding.encodeRelPos(
                    relPath,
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
            modelDisposable?.dispose();
            swapDisposable.dispose();
            overlay?.dispose();
            binding.disposeAll();
            bindingRef.current = null;
            setSessionRelPosEncoder(null);
            setSessionUndoRedoHandler(null);
            inSessionDocKeyRef.current?.set(false);
        };
    }, [editor, monaco, connected]);

    // Keep tracked renderer docs aligned with currently open tabs.
    useEffect(() => {
        if (!editor || !monaco || !connected || !bindingRef.current) {
            return;
        }
        const openRelPaths = new Set<string>();
        for (const fileId of openFiles) {
            const rel = toSessionBufferPath(fileId);
            if (rel) {
                openRelPaths.add(rel);
            }
        }
        bindingRef.current.syncOpenFiles(openRelPaths);
    }, [editor, monaco, connected, openFiles]);
}
