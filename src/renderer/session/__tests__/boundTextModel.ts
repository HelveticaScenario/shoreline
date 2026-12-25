import { afterEach } from 'vitest';
import type { editor } from 'monaco-editor';
import { realTextModel } from '../../app/__tests__/textModel';
import { registerBufferHooks } from '../registerBufferHooks';
import {
    isSessionApplyingRemote,
    setSessionApplyingRemote,
} from '../sessionBridge';
import { modelUriToBufferId } from '../sessionEditorBinding';
import type { YjsModelBinding } from '../yjsModelBinding';
import { bindingOver } from './bindingHarness';

const models: Record<string, editor.ITextModel> = {};
const idByUri = new Map<string, string>();
let bound: { binding: YjsModelBinding; unregister: () => void } | null = null;

/** The binding every bound model of the running test shares. */
function sharedBinding(): YjsModelBinding {
    if (!bound) {
        const binding = bindingOver(models, {
            onApplyingRemoteChange: setSessionApplyingRemote,
        });
        bound = {
            binding,
            unregister: registerBufferHooks(binding, () => idByUri),
        };
    }
    return bound.binding;
}

afterEach(() => {
    bound?.unregister();
    bound?.binding.disposeAll();
    bound = null;
    idByUri.clear();
    for (const id of Object.keys(models)) {
        delete models[id];
    }
});

/**
 * A real text model bound to its buffer's doc as an open tab's is outside a
 * session, whose undo and redo are the doc's. `docText` reads what the doc
 * holds, and `id` is its buffer in `binding`.
 */
export function boundTextModel(source: string, uri?: string) {
    const document = realTextModel(source, uri);
    const { model } = document;
    const id = modelUriToBufferId(model.uri)!;
    models[id] = model;
    idByUri.set(model.uri.toString(), id);
    const binding = sharedBinding();
    binding.attachModel(id, model);
    model.onDidChangeContent((event) => {
        if (!isSessionApplyingRemote()) {
            binding.applyLocalChanges(id, event.changes);
        }
    });
    return {
        ...document,
        binding,
        docText: () => binding.getText(id),
        id,
        redo: () => binding.redo(id),
        undo: () => binding.undo(id),
    };
}

export type BoundTextModel = ReturnType<typeof boundTextModel>;
