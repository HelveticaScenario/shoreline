import {
    useEffect,
    useEffectEvent,
    useLayoutEffect,
    useRef,
    useSyncExternalStore,
} from 'react';
import type { editor } from 'monaco-editor';
import electronAPI from '../electronAPI';
import { formatPath } from '../components/monaco/monacoHelpers';
import type { Monaco } from '../hooks/useCustomMonaco';
import { CursorBroadcast } from './cursorBroadcast';
import { releasePeer } from './peerFollow';
import { RemoteCursorOverlay } from './remoteCursorOverlay';
import {
    fromSessionBufferPath,
    getSessionBridgeState,
    setSessionUndoRedoHandler,
    subscribeSessionBridge,
} from './sessionBridge';
import {
    notifySessionDocChanged,
    setSessionEditorBinding,
} from './sessionEditorBinding';
import type { YjsModelBinding } from './yjsModelBinding';
import { createEditorYjsBinding, trackOpenModels } from './editorYjsBinding';
import { registerBufferHooks, uriToBufferId } from './registerBufferHooks';
import { useRemoteLockPreviewResync } from './useRemoteLockPreviewResync';
import { runYjsHistory } from './yjsUndoCommand';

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
    const trackOpenRef = useRef<(() => void) | null>(null);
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
        const resolveActiveBufferId = () =>
            uriToBufferId(editor.getModel()?.uri, idByUriRef.current);

        const binding = createEditorYjsBinding(editor, monaco, {
            onDocChanged: (bufferId, hydratedNow) => {
                onDocChangedRef.current?.(bufferId, hydratedNow);
                notifySessionDocChanged();
            },
            onModelSynced: (content) => handleModelSynced(content),
            onRemoteContent: (bufferId, content) =>
                handleRemoteContent(bufferId, content),
        });
        bindingRef.current = binding;

        const unregisterBufferHooks = registerBufferHooks(
            binding,
            () => idByUriRef.current,
        );
        setSessionEditorBinding(binding);
        // Undo and redo, by key, menu or panel, reach the buffer's doc.
        setSessionUndoRedoHandler((command) => {
            const bufferId = resolveActiveBufferId();
            releasePeer();
            return (
                bufferId !== null &&
                runYjsHistory(editor, binding, bufferId, command)
            );
        });

        const models = trackOpenModels(
            monaco,
            binding,
            () => idByUriRef.current,
        );
        trackOpenRef.current = models.trackOpen;

        const attachToActiveModel = () => {
            const model = editor.getModel();
            const bufferId = model
                ? uriToBufferId(model.uri, idByUriRef.current)
                : null;
            if (model && bufferId) {
                models.trackOpen();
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
            trackOpenRef.current = null;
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

        let cursorBroadcast: CursorBroadcast | null = null;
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
                    cursorBroadcast?.emit();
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
            cursorBroadcast?.renamePath(ev);
        });

        cursorBroadcast = new CursorBroadcast(editor, {
            bufferIdOf: (uri) => uriToBufferId(uri, idByUriRef.current),
            encodeRelPos: (bufferId, offset) =>
                binding.encodeRelPos(bufferId, offset),
        });

        return () => {
            onDocChangedRef.current = null;
            cursorBroadcast?.dispose();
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
        trackOpenRef.current?.();
    }, [editor, monaco, connected, openFiles]);

    useRemoteLockPreviewResync(connected, snapshot, bindingRef);
}
