import { PATCH_EXTENSIONS, patchExtension } from '../patchFiles';

/** The extension of a patch's song script, which replaces the patch's own. */
const SONG_EXTENSION = '.song.ts';

/** Whether `filePath` names a song script. */
export const isSongPath = (filePath: string): boolean =>
    filePath.toLowerCase().endsWith(SONG_EXTENSION);

/** The song script paired with the patch at `patchPath`, or null for a path that names no patch. */
export function songPathFor(patchPath: string): string | null {
    const ext = patchExtension(patchPath);
    return ext === undefined
        ? null
        : patchPath.slice(0, -ext.length) + SONG_EXTENSION;
}

/**
 * The patches song script `songPath` can pair with, most likely first: one
 * of each patch extension, which `songPathFor` maps back to it.
 */
export function patchPathsFor(songPath: string): string[] {
    if (!isSongPath(songPath)) {
        return [];
    }
    const stem = songPath.slice(0, -SONG_EXTENSION.length);
    return PATCH_EXTENSIONS.map((ext) => stem + ext);
}
