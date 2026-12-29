/**
 * The ways `.trans` and `.shift` line two patterns up, after Strudel. They
 * mirror the Rust `SpAlignmentMode` enum; called bare, each method is `in`.
 */
export const ALIGNMENT_MODES = [
    'in',
    'out',
    'mix',
    'squeeze',
    'squeezeout',
    'reset',
    'restart',
] as const;
export type AlignmentMode = (typeof ALIGNMENT_MODES)[number];
