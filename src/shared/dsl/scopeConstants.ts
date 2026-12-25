/** Fixed time window in milliseconds or a tempo-synced musical division. */
export type ScopeTimebase = number | 'beat' | 'bar';

/** Lane/channel selector for aligning all traces of a `.scope()` call to one trigger. */
export type ScopeTriggerSource = number | 'L' | 'R' | [number, 'L' | 'R'];

/** Trigger option accepted by `.scope({ trigger })`. */
export type ScopeTriggerConfig =
    number | boolean | 'single' | ['single', number];

/** Interactive acquisition mode shown in the editor chrome. */
export type ScopeTriggerMode = 'roll' | 'trig' | 'single';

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

export const MIN_SCOPE_TIMEBASE_MS = 1;
export const MAX_SCOPE_TIMEBASE_MS = 10_000;

export interface ScopeHeightLimits {
    defaultHeight: number;
    minHeight: number;
    maxHeight: number;
}

export function scopeHeightLimits(
    rowCount: number,
    hasGroupBar: boolean,
): ScopeHeightLimits {
    if (!hasGroupBar) {
        return {
            defaultHeight: DEFAULT_SCOPE_HEIGHT,
            maxHeight: MAX_SCOPE_HEIGHT,
            minHeight: MIN_SCOPE_HEIGHT,
        };
    }
    const rows = Math.max(1, rowCount);
    const chrome = SCOPE_GROUP_BAR_HEIGHT + (rows - 1) * SCOPE_SPLIT_GAP;
    return {
        defaultHeight: chrome + rows * DEFAULT_SPLIT_PANE_HEIGHT,
        maxHeight: chrome + rows * MAX_SCOPE_HEIGHT,
        minHeight: chrome + rows * MIN_SPLIT_PANE_HEIGHT,
    };
}

export function clampScopeHeight(
    height: number,
    min = MIN_SCOPE_HEIGHT,
    max = MAX_SCOPE_HEIGHT,
): number {
    return Math.round(Math.min(max, Math.max(min, height)));
}

/** Validate and normalize a `.scope({ timebase })` value, or return `null`. */
export function normalizeScopeTimebase(value: unknown): ScopeTimebase | null {
    if (value === 'beat' || value === 'bar') {
        return value;
    }
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
        return Math.min(
            MAX_SCOPE_TIMEBASE_MS,
            Math.max(MIN_SCOPE_TIMEBASE_MS, Math.round(value)),
        );
    }
    return null;
}

/** True when `range` is a `[min, max]` pair of finite numbers with `min < max`. */
export function isValidScopeRange(range: unknown): range is [number, number] {
    return (
        Array.isArray(range) &&
        range.length === 2 &&
        typeof range[0] === 'number' &&
        typeof range[1] === 'number' &&
        Number.isFinite(range[0]) &&
        Number.isFinite(range[1]) &&
        range[0] < range[1]
    );
}

export interface ScopeLaneLike {
    moduleId: string;
    portName: string;
    lane: number;
    side?: number;
}

/**
 * Group adjacent L/R sides of the same stereo lane into logical pairs,
 * returning indices into `lanes`. Mono lanes hold only `left`.
 */
export function groupScopeLanes(
    lanes: readonly ScopeLaneLike[],
): Array<{ left: number; right?: number }> {
    const groups: Array<{ left: number; right?: number }> = [];
    for (let i = 0; i < lanes.length; i++) {
        const cur = lanes[i];
        const next = lanes[i + 1];
        if (
            next &&
            (cur.side ?? 0) === 0 &&
            next.side === 1 &&
            next.moduleId === cur.moduleId &&
            next.portName === cur.portName &&
            next.lane === cur.lane
        ) {
            groups.push({ left: i, right: i + 1 });
            i++;
        } else {
            groups.push({ left: i });
        }
    }
    return groups;
}
