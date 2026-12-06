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

function splitTotalHeight(
    rowCount: number,
    hasGroupBar: boolean,
    singleHeight: number,
    paneHeight: number,
): number {
    if (!hasGroupBar) {
        return singleHeight;
    }
    const rows = Math.max(1, rowCount);
    return (
        SCOPE_GROUP_BAR_HEIGHT +
        rows * paneHeight +
        (rows - 1) * SCOPE_SPLIT_GAP
    );
}

export function defaultScopeTotalHeight(
    rowCount: number,
    hasGroupBar: boolean,
): number {
    return splitTotalHeight(
        rowCount,
        hasGroupBar,
        DEFAULT_SCOPE_HEIGHT,
        DEFAULT_SPLIT_PANE_HEIGHT,
    );
}

export function minScopeTotalHeight(
    rowCount: number,
    hasGroupBar: boolean,
): number {
    return splitTotalHeight(
        rowCount,
        hasGroupBar,
        MIN_SCOPE_HEIGHT,
        MIN_SPLIT_PANE_HEIGHT,
    );
}

export function maxScopeTotalHeight(
    rowCount: number,
    hasGroupBar: boolean,
): number {
    return splitTotalHeight(
        rowCount,
        hasGroupBar,
        MAX_SCOPE_HEIGHT,
        MAX_SCOPE_HEIGHT,
    );
}

export function clampScopeHeight(
    height: number,
    min = MIN_SCOPE_HEIGHT,
    max = MAX_SCOPE_HEIGHT,
): number {
    return Math.round(Math.min(max, Math.max(min, height)));
}
