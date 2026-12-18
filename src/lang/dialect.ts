/** Shoreline language dialect (`.sl`). */
export type PatchDialect = 'sl';

/** The dialect for any patch file or URI. */
export function dialectForPath(
    _pathOrUri: string | null | undefined,
): PatchDialect {
    return 'sl';
}
