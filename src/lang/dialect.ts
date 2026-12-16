/** Shoreline language dialect: `.sl` (current) or `.sl2` (experimental). */
export type PatchDialect = 'sl' | 'sl2';

function hasSl2Extension(lowerPath: string): boolean {
    return lowerPath.endsWith('.sl2') || lowerPath.endsWith('.sl2.mts');
}

/** The dialect implied by a file path or URI, defaulting to `'sl'`. */
export function dialectForPath(
    pathOrUri: string | null | undefined,
): PatchDialect {
    if (!pathOrUri) {
        return 'sl';
    }
    const lower = pathOrUri.toLowerCase();
    const noQuery = lower.split('?', 1)[0];
    if (hasSl2Extension(noQuery)) {
        return 'sl2';
    }
    const hash = noQuery.lastIndexOf('#');
    return hash !== -1 && hasSl2Extension(noQuery.slice(0, hash))
        ? 'sl2'
        : 'sl';
}
