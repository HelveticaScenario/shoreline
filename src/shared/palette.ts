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

/** The hues that say whose something is, the same ones on every player's screen. */
export const SESSION_HUES = {
    /** Unapplied edits of a player who left. */
    left: CHALK_PALETTE.mauve,
    /** Everyone else's unapplied edits. */
    others: CHALK_PALETTE.apricot,
    /** The user's own cursor, selection and unapplied edits. */
    own: CHALK_PALETTE.sky,
} as const;

/**
 * The hues of the players' names and cursors on each other's screens, used
 * again when there are more players than hues. No two may look alike, nor any
 * like one of `SESSION_HUES`.
 */
export const PEER_PALETTE = [
    CHALK_PALETTE.sage,
    CHALK_PALETTE.coral,
    CHALK_PALETTE.teal,
    CHALK_PALETTE.gold,
    CHALK_PALETTE.frost,
] as const;
