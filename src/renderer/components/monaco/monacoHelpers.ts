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
