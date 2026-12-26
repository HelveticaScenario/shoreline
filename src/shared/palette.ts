/**
 * Shared low-chroma accent palette tuned for pure achromatic dark grounds
 * (Phosphor Chalk: OKLCH C ≈ 0.05–0.145, L ≈ 0.67–0.83).
 */
export const CHALK_PALETTE = {
    amber: '#e5b567',
    apricot: '#f0a45d',
    coral: '#e06c75',
    frost: '#8fbcbb',
    gold: '#e5c07b',
    mauve: '#b48ead',
    sage: '#9ec27a',
    sky: '#6cb6ff',
    teal: '#4ec9b0',
} as const;

/** The user's own hue on their own screen: their cursor, and their unapplied edits. */
export const OWN_HUE = CHALK_PALETTE.sky;

/**
 * Ordered peer hues for multiplayer sessions, drawn from `CHALK_PALETTE`. No
 * two may look alike, nor any like `OWN_HUE`, since a hue says whose cursor or
 * edit is shown. Teal, which the user's own selection has, comes last.
 */
export const PEER_PALETTE = [
    CHALK_PALETTE.apricot,
    CHALK_PALETTE.sage,
    CHALK_PALETTE.coral,
    CHALK_PALETTE.mauve,
    CHALK_PALETTE.gold,
    CHALK_PALETTE.frost,
    CHALK_PALETTE.teal,
] as const;
