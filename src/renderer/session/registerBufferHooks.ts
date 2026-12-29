import {
    setBufferGestureHook,
    setBufferStateEncoder,
} from './sessionBufferHooks';
import { modelUriToBufferId } from './sessionEditorBinding';
import type { YjsModelBinding } from './yjsModelBinding';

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

/** Route the hooks of `sessionBufferHooks.ts` to `binding`; returns the unregister. */
export function registerBufferHooks(
    binding: YjsModelBinding,
    idByUri: () => ReadonlyMap<string, string>,
): () => void {
    setBufferStateEncoder((bufferId, expectedContent) =>
        binding.encodeState(bufferId, expectedContent),
    );
    const runInGesture = (
        uri: BufferUri,
        isContinuation: boolean,
        fn: () => void,
    ) => {
        const bufferId = uriToBufferId(uri, idByUri());
        if (bufferId) {
            binding.runInGesture(bufferId, isContinuation, fn);
        } else {
            fn();
        }
    };
    setBufferGestureHook({
        formatInGesture: (uri, fn) => {
            const bufferId = uriToBufferId(uri, idByUri());
            if (bufferId) {
                binding.formatInGesture(bufferId, fn);
            } else {
                fn();
            }
        },
        land: (uri) => {
            const bufferId = uriToBufferId(uri, idByUri());
            if (bufferId) {
                binding.syncLocalPreviewToYjs(bufferId);
            }
        },
        preview: (uri, isContinuation, edits, write) => {
            const bufferId = uriToBufferId(uri, idByUri());
            if (bufferId && !isContinuation) {
                // What another open gesture shows is an undo step of its own.
                binding.syncLocalPreviewToYjs(bufferId);
            }
            if (
                !bufferId ||
                !binding.applyCodePreviewEdits(bufferId, edits, { write })
            ) {
                runInGesture(uri, isContinuation, write);
            }
        },
        runHistory: (uri, command) => {
            const bufferId = uriToBufferId(uri, idByUri());
            if (bufferId) {
                binding[command](bufferId);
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
