/** The extension new patches are saved with. */
export const PATCH_EXTENSION = '.sl';

/** The experimental Shoreline v2 patch extension. */
export const SL2_EXTENSION = '.sl2';

/**
 * Every extension the app opens, runs and stamps as a patch: `.sl`, `.sl2`,
 * plus the `.mjs` and `.js` files patches are also kept in.
 */
const PATCH_EXTENSIONS = [PATCH_EXTENSION, SL2_EXTENSION, '.mjs', '.js'];

/** The save dialog's filter for patch files. */
export const PATCH_FILE_FILTER = {
    extensions: PATCH_EXTENSIONS.map((ext) => ext.slice(1)),
    name: 'Shoreline Patches',
};

/** The patch extension `filePath` ends with, as spelled there, or undefined for any other file. */
export function patchExtension(filePath: string): string | undefined {
    const lower = filePath.toLowerCase();
    const ext = PATCH_EXTENSIONS.find((e) => lower.endsWith(e));
    return ext === undefined ? undefined : filePath.slice(-ext.length);
}

/** Whether `filePath` names a patch file. */
export function isPatchPath(filePath: string): boolean {
    return patchExtension(filePath) !== undefined;
}

/** Whether `filePath` names a `.sl2` patch file. */
export function isSl2Path(filePath: string): boolean {
    return patchExtension(filePath)?.toLowerCase() === SL2_EXTENSION;
}
