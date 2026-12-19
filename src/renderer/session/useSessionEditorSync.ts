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
import { formatPath, unformatPath } from '../components/monaco/monacoHelpers';
import type { Monaco } from '../hooks/useCustomMonaco';
import { RemoteCursorOverlay } from './remoteCursorOverlay';
import {
    fromSessionBufferPath,
    getSessionBridgeState,
    isInMultiplayerSession,
    isSessionApplyingRemote,
    modelUriToSessionBufferPath,
    notifyRemoteBufferUpdate,
    setBufferGestureHook,
    setBufferStateEncoder,
    setSessionApplyingRemote,
    setSessionCodePreviewHandler,
    setSessionModelTextGetter,
    setSessionRelPosEncoder,
    setSessionRelPosResolver,
    setSessionResyncModelHandler,
    setSessionSyncPreviewHandler,
    setSessionUndoRedoHandler,
    subscribeSessionBridge,
    toSessionBufferPath,
    trackPendingAutoClaim,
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

function uriToBufferId(
    uri:
        | { fsPath?: string; path?: string; toString?: () => string }
        | null
        | undefined,
    idByUri: ReadonlyMap<string, string>,
): string | null {
    if (!uri) {
        return null;
    }
    const serialized = uri.toString?.();
    if (serialized) {
        const exact = idByUri.get(serialized);
        if (exact) {
            return exact;
        }
    }
    const raw = uri.fsPath ?? uri.path;
    if (!raw) {
        return null;
    }
    const unformatted = unformatPath(raw);
    if (
        unformatted.startsWith('/untitled-') ||
        unformatted.startsWith('/untitled:')
    ) {
        return unformatted.slice(1);
    }
    return unformatted;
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

        const binding = new YjsModelBinding({
            alwaysOn: true,
            closeFile: (bufferId) => {
                const rel = toSessionBufferPath(bufferId);
                if (rel) {
                    void electronAPI.session.closeFile(rel);
                }
            },
            eolLf: monaco.editor.EndOfLineSequence.LF,
            getDocState: (bufferId) => {
                const rel = toSessionBufferPath(bufferId);
                return rel
                    ? electronAPI.session.getDocState(rel)
                    : Promise.resolve(null);
            },
            getModel: (bufferId) => {
                const m = monaco.editor.getModel(
                    monaco.Uri.parse(formatPath(bufferId)),
                );
                return m && !m.isDisposed() ? m : null;
            },
            isActiveModel: (model) => editor.getModel() === model,
            isConnected: isInMultiplayerSession,
            isSessionDoc: (bufferId) => toSessionBufferPath(bufferId) !== null,
            onApplyingRemoteChange: setSessionApplyingRemote,
            onDocChanged: (bufferId, hydratedNow) => {
                onDocChangedRef.current?.(bufferId, hydratedNow);
            },
            onModelSynced: (content) => handleModelSynced(content),
            onPreviewContent: (bufferId, content) => {
                handleRemoteContent(bufferId, content);
            },
            onRemoteContent: (bufferId, content) => {
                handleRemoteContent(bufferId, content);
                notifyRemoteBufferUpdate(bufferId);
            },
            openFile: (bufferId) => {
                const rel = toSessionBufferPath(bufferId);
                if (!rel) {
                    return Promise.reject(
                        new Error(`Buffer "${bufferId}" is outside workspace`),
                    );
                }
                return electronAPI.session.openFile(rel);
            },
            sendUpdate: (bufferId, update) => {
                const rel = toSessionBufferPath(bufferId);
                if (rel && isInMultiplayerSession()) {
                    trackPendingAutoClaim(
                        electronAPI.session
                            .applyYjsUpdate(rel, update)
                            .catch(() => {}),
                    );
                }
            },
        });
        bindingRef.current = binding;

        const runYjsUndo = () => {
            const bufferId = resolveActiveBufferId();
            if (bufferId) {
                binding.undo(bufferId);
            }
        };
        const runYjsRedo = () => {
            const bufferId = resolveActiveBufferId();
            if (bufferId) {
                binding.redo(bufferId);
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

        setBufferStateEncoder((bufferId, expectedContent) =>
            binding.encodeState(bufferId, expectedContent),
        );
        setBufferGestureHook({
            runInGesture: (uri, isContinuation, fn) => {
                const bufferId = uriToBufferId(uri, idByUriRef.current);
                if (bufferId) {
                    binding.runInGesture(bufferId, isContinuation, fn);
                } else {
                    fn();
                }
            },
            stopUndoCapturing: (uri) => {
                const bufferId = uriToBufferId(uri, idByUriRef.current);
                if (bufferId) {
                    binding.stopUndoCapturing(bufferId);
                }
            },
        });
        setSessionRelPosEncoder((pathOrRel, offset) => {
            const bufferId = fromSessionBufferPath(pathOrRel) ?? pathOrRel;
            return binding.encodeRelPos(bufferId, offset);
        });
        setSessionRelPosResolver((pathOrRel, bytes) => {
            const bufferId = fromSessionBufferPath(pathOrRel) ?? pathOrRel;
            return binding.resolveRelPos(bufferId, bytes);
        });
        setSessionCodePreviewHandler((pathOrRel, edits) => {
            const bufferId = fromSessionBufferPath(pathOrRel) ?? pathOrRel;
            return binding.applyCodePreviewEdits(bufferId, edits);
        });
        setSessionModelTextGetter((pathOrRel) => {
            const bufferId = fromSessionBufferPath(pathOrRel) ?? pathOrRel;
            return binding.getModelText(bufferId);
        });
        setSessionResyncModelHandler((pathOrRel) => {
            const bufferId = fromSessionBufferPath(pathOrRel) ?? pathOrRel;
            binding.resyncModel(bufferId);
        });
        setSessionSyncPreviewHandler((pathOrRel) => {
            const bufferId = fromSessionBufferPath(pathOrRel) ?? pathOrRel;
            return binding.syncLocalPreviewToYjs(bufferId);
        });
        setSessionUndoRedoHandler((command) => {
            const bufferId = resolveActiveBufferId();
            if (!bufferId || !binding.hasDoc(bufferId)) {
                return false;
            }
            if (command === 'undo') {
                binding.undo(bufferId);
            } else {
                binding.redo(bufferId);
            }
            return true;
        });

        // Listen to ALL open Monaco models (not just the active model) so
        // edits to background models (Performance Window, LSP code actions,
        // async EditGesture formatting after tab switch) stay in sync with Yjs.
        const modelDisposables = new Map<
            editor.ITextModel,
            { dispose: () => void }
        >();
        const trackModel = (model: editor.ITextModel) => {
            if (model.isDisposed() || modelDisposables.has(model)) {
                return;
            }
            const bufferId = uriToBufferId(model.uri, idByUriRef.current);
            if (!bufferId) {
                return;
            }
            binding.attachModel(bufferId, model);
            const changeSub = model.onDidChangeContent((event) => {
                if (isSessionApplyingRemote()) {
                    return;
                }
                const targetId = uriToBufferId(model.uri, idByUriRef.current);
                if (!targetId) {
                    return;
                }
                binding.applyLocalChanges(targetId, event.changes);
            });
            const disposeSub = model.onWillDispose(() => {
                changeSub.dispose();
                disposeSub.dispose();
                modelDisposables.delete(model);
            });
            modelDisposables.set(model, {
                dispose: () => {
                    changeSub.dispose();
                    disposeSub.dispose();
                },
            });
        };

        for (const existing of monaco.editor.getModels()) {
            trackModel(existing);
        }
        const createModelSub = monaco.editor.onDidCreateModel(trackModel);

        const attachToActiveModel = () => {
            const model = editor.getModel();
            const bufferId = model
                ? uriToBufferId(model.uri, idByUriRef.current)
                : null;
            ctxKey.set(Boolean(bufferId));
            if (model && bufferId) {
                trackModel(model);
                binding.attachModel(bufferId, model);
            }
        };

        attachToActiveModel();
        const swapDisposable = editor.onDidChangeModel(attachToActiveModel);

        return () => {
            createModelSub.dispose();
            for (const sub of modelDisposables.values()) {
                sub.dispose();
            }
            modelDisposables.clear();
            swapDisposable.dispose();
            binding.disposeAll();
            bindingRef.current = null;
            setBufferStateEncoder(null);
            setBufferGestureHook(null);
            setSessionCodePreviewHandler(null);
            setSessionModelTextGetter(null);
            setSessionRelPosEncoder(null);
            setSessionRelPosResolver(null);
            setSessionUndoRedoHandler(null);
            setSessionResyncModelHandler(null);
            setSessionSyncPreviewHandler(null);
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

    // If a remote peer releases a control lock (e.g. cancelled drag or abrupt
    // disconnect) without a Yjs commit landing, reconcile any lingering live
    // code preview back to authoritative Y.Doc text after a brief grace window.
    const prevRemoteLockPathsRef = useRef(new Set<string>());
    useEffect(() => {
        const currentRemotePaths = new Set<string>();
        if (connected && snapshot.controlLocks) {
            for (const [relPath, locks] of Object.entries(
                snapshot.controlLocks,
            )) {
                for (const lock of Object.values(locks)) {
                    if (lock.peerId !== snapshot.selfId) {
                        currentRemotePaths.add(relPath);
                        break;
                    }
                }
            }
        }
        const timers: ReturnType<typeof setTimeout>[] = [];
        for (const prevPath of prevRemoteLockPathsRef.current) {
            if (!currentRemotePaths.has(prevPath)) {
                const absPath = fromSessionBufferPath(prevPath) ?? prevPath;
                timers.push(
                    setTimeout(() => {
                        const binding = bindingRef.current;
                        if (binding?.hasPreview(absPath)) {
                            binding.resyncModel(absPath);
                        }
                    }, 250),
                );
            }
        }
        prevRemoteLockPathsRef.current = currentRemotePaths;
        return () => {
            for (const t of timers) {
                clearTimeout(t);
            }
        };
    }, [connected, snapshot.controlLocks, snapshot.selfId]);
}
