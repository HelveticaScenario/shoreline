/**
 * The editor language of patches and docs examples. A patch is TypeScript,
 * whose types the executor strips before it runs.
 */
export const PATCH_LANGUAGE = 'typescript';

/** The language of the buffer `bufferId`: JSON for settings, else a patch. */
export const bufferLanguage = (bufferId: string) =>
    bufferId.endsWith('.json') ? 'json' : PATCH_LANGUAGE;
