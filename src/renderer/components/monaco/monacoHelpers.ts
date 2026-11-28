import type { Monaco } from '../../hooks/useCustomMonaco';

// Apply the generated DSL .d.ts library to Monaco and expose some
// Debug handles on window so we can inspect schemas and lib source
// From the browser console.
export function applyDslLibToMonaco(monaco: Monaco, libSource: string) {
    if (!monaco || !libSource) {
        return {};
    }

    const ts = monaco.typescript;
    const jsDefaults = ts.typescriptDefaults;
    const extraLib = jsDefaults.addExtraLib(
        libSource,
        'file:///modular/dsl-lib.d.ts',
    );
    const extraLibModel = monaco.editor.createModel(
        libSource,
        'typescript',
        monaco.Uri.parse('file:///modular/dsl-lib.d.ts'),
    );
    extraLibModel.onDidChangeContent((_e) => {
        // TODO: Make this model read-only
    });
    return { extraLib, extraLibModel };
}

export function formatPath(currentFile: string) {
    if (!currentFile.startsWith('/')) {
        currentFile = '/' + currentFile;
    }
    // Patches are TypeScript, and the worker reads a model's syntax from its
    // extension, so every patch gets .mts; .json keeps its own URI, so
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
