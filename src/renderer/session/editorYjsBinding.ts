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
import { uriToBufferId } from './registerBufferHooks';
import { YjsModelBinding } from './yjsModelBinding';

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
        onRemoteContent,
        openFile: (bufferId) => {
            const rel = toSessionBufferPath(bufferId);
            if (!rel) {
                return Promise.reject(
                    new Error(`Buffer "${bufferId}" is outside workspace`),
                );
            }
            return electronAPI.session.openFile(rel);
        },
        sendUpdate: (bufferId, update, kind) => {
            const rel = toSessionBufferPath(bufferId);
            if (rel && isInMultiplayerSession()) {
                void electronAPI.session
                    .applyYjsUpdate(rel, update, kind)
                    .catch(() => {});
            }
        },
    });
}

/** The name Monaco gives the edits that formatting makes. */
const FORMAT_EDIT = 'formatEditsCommand';

/** Whether formatting made a change. Monaco says so, but its types do not. */
const isFormatting = (event: editor.IModelContentChangedEvent): boolean =>
    (
        event as { detailedReasons?: { metadata?: { name?: string } }[] }
    ).detailedReasons?.some(({ metadata }) => metadata?.name === FORMAT_EDIT) ??
    false;

/**
 * Bind the Monaco model of every open buffer, present and future, to
 * `binding`; other models (docs, diffs) are no buffer's. `trackOpen` binds
 * the models of buffers opened since.
 */
export function trackOpenModels(
    monaco: Monaco,
    binding: YjsModelBinding,
    idByUri: () => ReadonlyMap<string, string>,
): { trackOpen: () => void; dispose: () => void } {
    // Listen to every open buffer's model (not just the active model) so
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
        const bufferId = idByUri().get(model.uri.toString());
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
            binding.applyLocalChanges(
                targetId,
                event.changes,
                isFormatting(event),
            );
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

    const trackOpen = () => {
        for (const model of monaco.editor.getModels()) {
            trackModel(model);
        }
    };
    trackOpen();
    const createModelSub = monaco.editor.onDidCreateModel(trackModel);
    return {
        dispose: () => {
            createModelSub.dispose();
            for (const sub of modelDisposables.values()) {
                sub.dispose();
            }
            modelDisposables.clear();
        },
        trackOpen,
    };
}
