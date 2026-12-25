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

/**
 * Ordered peer hues for multiplayer sessions, drawn from `CHALK_PALETTE`. No
 * two may look alike, since a hue says whose cursor or edit is shown.
 */
export const PEER_PALETTE = [
    CHALK_PALETTE.sky,
    CHALK_PALETTE.apricot,
    CHALK_PALETTE.teal,
    CHALK_PALETTE.mauve,
    CHALK_PALETTE.gold,
    CHALK_PALETTE.coral,
    CHALK_PALETTE.frost,
    CHALK_PALETTE.sage,
] as const;
