/** Shoreline language dialect: `.sl` (current) or `.sl2` (experimental). */
export type PatchDialect = 'sl' | 'sl2';

/** The dialect implied by a file path or URI, defaulting to `'sl'`. */
export function dialectForPath(
    pathOrUri: string | null | undefined,
): PatchDialect {
    if (!pathOrUri) {
        return 'sl';
    }
    const clean = pathOrUri.split(/[?#]/, 1)[0].toLowerCase();
    return clean.endsWith('.sl2') || clean.endsWith('.sl2.mts') ? 'sl2' : 'sl';
}
