import type { editor } from 'monaco-editor';
import type { Monaco } from '../../hooks/useCustomMonaco';

/** The DSL's declarations as a model, which definitions and docs open. */
export function createDslLibModel(
    monaco: Monaco,
    libSource: string,
): editor.ITextModel {
    return monaco.editor.createModel(
        libSource,
        'typescript',
        monaco.Uri.parse('file:///modular/dsl-lib.d.ts'),
    );
}

export function formatPath(currentFile: string) {
    if (!currentFile.startsWith('/')) {
        currentFile = '/' + currentFile;
    }
    // Every patch is a TypeScript model, .mts; .json keeps its own URI, so
    // keybindings.json and config.json stay JSON models.
    if (!currentFile.endsWith('.json')) {
        currentFile += '.mts';
    }
    return `file://${currentFile}`;
}

/** Whether a model is a patch: a buffer or docs example, never the DSL lib. */
export function isPatchModel(model: { uri: { path: string } }): boolean {
    return model.uri.path.endsWith('.mts');
}
