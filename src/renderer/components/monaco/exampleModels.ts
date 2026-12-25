import type { editor } from 'monaco-editor';
import type { Monaco } from '../../hooks/useCustomMonaco';
import { DOCS_EXAMPLE_ROOT } from '../../../shared/languageTooling';
import { PATCH_LANGUAGE } from './patchLanguage';

interface Shared {
    model: editor.ITextModel;
    users: number;
}

/**
 * One model per example text in use, shared by every editor showing it. A
 * model lives only while an editor shows it. The language server learns of
 * one when it is first asked about (see `docsDocuments`).
 */
const shared = new Map<string, Shared>();
let nextId = 0;

/** The model of `code`, held until `releaseExampleModel`. */
export function acquireExampleModel(
    monaco: Monaco,
    code: string,
): editor.ITextModel {
    let entry = shared.get(code);
    if (!entry) {
        const uri = monaco.Uri.parse(`${DOCS_EXAMPLE_ROOT}${nextId++}.mts`);
        entry = {
            model: monaco.editor.createModel(code, PATCH_LANGUAGE, uri),
            users: 0,
        };
        shared.set(code, entry);
    }
    entry.users++;
    return entry.model;
}

export function releaseExampleModel(code: string): void {
    const entry = shared.get(code);
    if (entry && --entry.users === 0) {
        shared.delete(code);
        entry.model.dispose();
    }
}
