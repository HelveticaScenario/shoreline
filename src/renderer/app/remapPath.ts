/** Whether `path` is written the Windows way, where `\` and `/` both separate
 *  folders. Elsewhere a `\` is part of a name. */
const isWindowsPath = (path: string) => /^(?:[a-zA-Z]:[\\/]|\\\\)/.test(path);

const slashed = (path: string) =>
    isWindowsPath(path) ? path.replace(/\\/g, '/') : path;

/** Where the last folder separator of `path` is, or -1 when it has none. */
export const lastSeparatorIndex = (path: string) =>
    slashed(path).lastIndexOf('/');

/**
 * The path `path` takes when the file or folder `oldPath` moves to `newPath`:
 * `path` itself unless it is `oldPath` or lies inside it.
 */
export const remapPath = (
    path: string,
    oldPath: string,
    newPath: string,
): string => {
    const from = slashed(oldPath);
    const at = slashed(path);
    if (at === from) {
        return newPath;
    }
    return at.startsWith(`${from}/`)
        ? newPath + path.slice(oldPath.length)
        : path;
};
