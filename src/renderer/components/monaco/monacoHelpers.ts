import { isSongPath } from '../../../shared/song/songPaths';

export function formatPath(currentFile: string) {
    if (!currentFile.startsWith('/')) {
        currentFile = '/' + currentFile;
    }
    // Every patch is a TypeScript model, .mts; .json keeps its own URI, so
    // keybindings.json and config.json stay JSON models, and a song script
    // keeps its own, which the language server knows it by.
    if (!currentFile.endsWith('.json') && !isSongPath(currentFile)) {
        currentFile += '.mts';
    }
    return `file://${currentFile}`;
}

/**
 * Inverse of `formatPath` for Monaco model URIs: strips `file://` and the
 * synthetic `.mts` suffix appended to non-`.json` buffers (while keeping real
 * `.mts` files untouched if they already ended in `.mts.mts`).
 */
export function unformatPath(raw: string): string {
    let p = raw.startsWith('file://') ? raw.slice('file://'.length) : raw;
    if (p.endsWith('.mts')) {
        p = p.slice(0, -'.mts'.length);
    }
    return p;
}
