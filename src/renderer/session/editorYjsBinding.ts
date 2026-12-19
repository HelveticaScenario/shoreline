import type { editor } from 'monaco-editor';
import electronAPI from '../electronAPI';
import { formatPath } from '../components/monaco/monacoHelpers';
import type { Monaco } from '../hooks/useCustomMonaco';
import {
    isInMultiplayerSession,
    isSessionApplyingRemote,
    setSessionApplyingRemote,
    toSessionBufferPath,
} from './sessionBridge';
import { modelUriToBufferId } from './sessionEditorBinding';
import {
    notifyRemoteBufferUpdate,
    trackPendingAutoClaim,
} from './sessionControlDrag';
import {
    setBufferGestureHook,
    setBufferStateEncoder,
} from './sessionBufferHooks';
import { YjsModelBinding } from './yjsModelBinding';

type BufferUri =
    | { fsPath?: string; path?: string; toString?: () => string }
    | null
    | undefined;

/** The buffer id of `uri`: its open tab's id when `idByUri` knows it. */
export function uriToBufferId(
    uri: BufferUri,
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
    return modelUriToBufferId(uri);
}

/**
 * The always-on Yjs binding for every open buffer of `editor`, keyed by
 * buffer id; buffers inside the session workspace sync with the session.
 */
export function createEditorYjsBinding(
    editor: editor.IStandaloneCodeEditor,
    monaco: Monaco,
    {
        onDocChanged,
        onModelSynced,
        onRemoteContent,
    }: {
        onDocChanged: (bufferId: string, hydratedNow?: boolean) => void;
        onModelSynced: (content: string) => void;
        onRemoteContent: (bufferId: string, content: string) => void;
    },
): YjsModelBinding {
    return new YjsModelBinding({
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
        onDocChanged,
        onModelSynced,
        onPreviewContent: (bufferId, content) => {
            onRemoteContent(bufferId, content);
        },
        onRemoteContent: (bufferId, content) => {
            onRemoteContent(bufferId, content);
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
}

/** Route buffer state export and `EditGesture` undo grouping to `binding`; returns the unregister. */
export function registerBufferHooks(
    binding: YjsModelBinding,
    idByUri: () => ReadonlyMap<string, string>,
): () => void {
    setBufferStateEncoder((bufferId, expectedContent) =>
        binding.encodeState(bufferId, expectedContent),
    );
    setBufferGestureHook({
        runInGesture: (uri, isContinuation, fn) => {
            const bufferId = uriToBufferId(uri, idByUri());
            if (bufferId) {
                binding.runInGesture(bufferId, isContinuation, fn);
            } else {
                fn();
            }
        },
        stopUndoCapturing: (uri) => {
            const bufferId = uriToBufferId(uri, idByUri());
            if (bufferId) {
                binding.stopUndoCapturing(bufferId);
            }
        },
    });
    return () => {
        setBufferStateEncoder(null);
        setBufferGestureHook(null);
    };
}

/**
 * Bind every Monaco model, present and future, to `binding`; returns `track`
 * for a model to bind now and `dispose` to stop listening.
 */
export function trackAllModels(
    monaco: Monaco,
    binding: YjsModelBinding,
    idByUri: () => ReadonlyMap<string, string>,
): { track: (model: editor.ITextModel) => void; dispose: () => void } {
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
        const bufferId = uriToBufferId(model.uri, idByUri());
        if (!bufferId) {
            return;
        }
        binding.attachModel(bufferId, model);
        const changeSub = model.onDidChangeContent((event) => {
            if (isSessionApplyingRemote()) {
                return;
            }
            const targetId = uriToBufferId(model.uri, idByUri());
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
    return {
        dispose: () => {
            createModelSub.dispose();
            for (const sub of modelDisposables.values()) {
                sub.dispose();
            }
            modelDisposables.clear();
        },
        track: trackModel,
    };
}
