/** Default, minimum, and maximum heights (CSS px) for `.scope()`. */
export const DEFAULT_SCOPE_HEIGHT = 128;
export const MIN_SCOPE_HEIGHT = 128;
export const MAX_SCOPE_HEIGHT = 400;
/** Fixed height (CSS px) of the shared control bar rendered above split scopes. */
export const SCOPE_GROUP_BAR_HEIGHT = 28;
/** Vertical/horizontal gap (CSS px) between split scope panes. */
export const SCOPE_SPLIT_GAP = 4;
/** Minimum per-row pane height (CSS px) in split mode (fits 5-row gutter comfortably). */
export const MIN_SPLIT_PANE_HEIGHT = 84;
/** Default per-row pane height (CSS px) in split mode (so 1-row split totals 128 px). */
export const DEFAULT_SPLIT_PANE_HEIGHT =
    DEFAULT_SCOPE_HEIGHT - SCOPE_GROUP_BAR_HEIGHT;

export function defaultScopeTotalHeight(
    rowCount: number,
    hasGroupBar: boolean,
): number {
    if (!hasGroupBar) {
        return DEFAULT_SCOPE_HEIGHT;
    }
    const rows = Math.max(1, rowCount);
    return (
        SCOPE_GROUP_BAR_HEIGHT +
        rows * DEFAULT_SPLIT_PANE_HEIGHT +
        (rows - 1) * SCOPE_SPLIT_GAP
    );
}

export function minScopeTotalHeight(
    rowCount: number,
    hasGroupBar: boolean,
): number {
    if (!hasGroupBar) {
        return MIN_SCOPE_HEIGHT;
    }
    const rows = Math.max(1, rowCount);
    return (
        SCOPE_GROUP_BAR_HEIGHT +
        rows * MIN_SPLIT_PANE_HEIGHT +
        (rows - 1) * SCOPE_SPLIT_GAP
    );
}

export function maxScopeTotalHeight(
    rowCount: number,
    hasGroupBar: boolean,
): number {
    if (!hasGroupBar) {
        return MAX_SCOPE_HEIGHT;
    }
    const rows = Math.max(1, rowCount);
    return (
        SCOPE_GROUP_BAR_HEIGHT +
        rows * MAX_SCOPE_HEIGHT +
        (rows - 1) * SCOPE_SPLIT_GAP
    );
}

export function clampScopeHeight(
    height: number,
    min = MIN_SCOPE_HEIGHT,
    max = MAX_SCOPE_HEIGHT,
): number {
    return Math.round(Math.min(max, Math.max(min, height)));
}
