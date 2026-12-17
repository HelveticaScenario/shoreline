/** Shoreline language dialect: `.sl2` is the active format; `'sl'` is retained only for legacy migration. */
export type PatchDialect = 'sl' | 'sl2';

/**
 * The dialect for any patch file or URI. All patches now run under `.sl2`
 * regardless of file extension (`.sl`, `.sl2`, or untitled).
 */
export function dialectForPath(
    _pathOrUri: string | null | undefined,
): PatchDialect {
    return 'sl2';
}
