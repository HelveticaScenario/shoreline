import type { ScopeStereoCell, ScopeView } from '../../types/editor';
import {
    SCOPE_GROUP_BAR_HEIGHT,
    SCOPE_SPLIT_GAP,
    type ScopeTriggerSource,
    clampScopeHeight,
    scopeHeightLimits,
} from '../../../shared/dsl/scopeConstants';
import { PIANOROLL_HEIGHT } from '../../app/pianoroll/pianorollChrome';
import type { ScopeTriggerOption } from '../../app/ScopeControlsView';

/** One canvas of a zone: the lanes it draws, and its place in the group. */
export interface ScopePaneSpec {
    laneKeys: string[];
    key: string;
    sideLabel?: 'L' | 'R';
    triggerSpec?: ScopeTriggerSource;
}

/**
 * A view's canvases as rows of columns:
 * - unsplit: 1 row × 1 cell (all lanes overlaid)
 * - 'vertical': N rows × 1 cell
 * - 'horizontal': 1 row × N cells
 * - 'stereo': 1 row per logical lane, a stereo lane split into labeled
 *   [L, R] cells and a mono lane a single full-width cell.
 */
export function scopePaneRows(view: ScopeView): ScopePaneSpec[][] {
    const laneKeys = view.laneKeys ?? [];
    const flatCells: ScopeStereoCell[] =
        !view.pianoroll && view.laneRows && view.laneRows.length > 0
            ? view.laneRows.flat()
            : laneKeys.map((laneKey, i) => ({ laneKey, triggerSpec: i }));

    if (view.split === 'stereo' && laneKeys.length > 0) {
        const sourceRows: ScopeStereoCell[][] =
            view.laneRows && view.laneRows.length > 0
                ? view.laneRows
                : flatCells.map((cell) => [cell]);
        let idx = 0;
        return sourceRows.map((row) =>
            row.map((cell) => ({
                key: `${view.key}#${idx++}`,
                laneKeys: [cell.laneKey],
                sideLabel: cell.sideLabel,
                triggerSpec: cell.triggerSpec,
            })),
        );
    }
    if (
        (view.split === 'vertical' || view.split === 'horizontal') &&
        laneKeys.length > 1
    ) {
        const specs: ScopePaneSpec[] = flatCells.map((cell, i) => ({
            key: `${view.key}#${i}`,
            laneKeys: [cell.laneKey],
            triggerSpec: cell.triggerSpec,
        }));
        return view.split === 'vertical' ? specs.map((s) => [s]) : [specs];
    }
    return [[{ key: view.key, laneKeys }]];
}

function formatTriggerLabel(
    spec: ScopeTriggerSource | undefined,
    fallbackIdx: number,
): string {
    if (typeof spec === 'string') {
        return spec;
    }
    if (Array.isArray(spec)) {
        return `Lane ${spec[0]} · ${spec[1]}`;
    }
    if (typeof spec === 'number') {
        return `Lane ${spec}`;
    }
    return `Lane ${fallbackIdx}`;
}

/** The group bar's trigger-source choices: one per pane that draws a lane. */
export function scopeTriggerOptions(
    rows: ScopePaneSpec[][],
): ScopeTriggerOption[] {
    const options: ScopeTriggerOption[] = [];
    let paneIdx = 0;
    for (const row of rows) {
        for (const spec of row) {
            const laneKey = spec.laneKeys[0];
            if (laneKey) {
                options.push({
                    label: formatTriggerLabel(spec.triggerSpec, paneIdx),
                    laneKey,
                    spec: spec.triggerSpec ?? paneIdx,
                });
            }
            paneIdx++;
        }
    }
    return options;
}

/** A zone's height limits in CSS px, and how a total splits across rows. */
export interface ScopeZoneHeights {
    defaultHeight: number;
    minHeight: number;
    maxHeight: number;
    initialHeight: number;
    rowHeights(totalHeight: number): number[];
}

export function scopeZoneHeights(
    view: ScopeView,
    rowCount: number,
    hasGroupBar: boolean,
): ScopeZoneHeights {
    if (view.pianoroll) {
        const height =
            rowCount * PIANOROLL_HEIGHT + (rowCount - 1) * SCOPE_SPLIT_GAP;
        return {
            defaultHeight: height,
            initialHeight: height,
            maxHeight: height,
            minHeight: height,
            rowHeights: () =>
                Array.from({ length: rowCount }, () => PIANOROLL_HEIGHT),
        };
    }
    const headerHeight = hasGroupBar ? SCOPE_GROUP_BAR_HEIGHT : 0;
    const { defaultHeight, maxHeight, minHeight } = scopeHeightLimits(
        rowCount,
        hasGroupBar,
    );
    return {
        defaultHeight,
        initialHeight: clampScopeHeight(
            view.height ?? defaultHeight,
            minHeight,
            maxHeight,
        ),
        maxHeight,
        minHeight,
        rowHeights: (totalHeight) => {
            const remaining = Math.max(
                rowCount,
                totalHeight - headerHeight - (rowCount - 1) * SCOPE_SPLIT_GAP,
            );
            const base = Math.floor(remaining / rowCount);
            const extra = remaining - base * rowCount;
            return Array.from(
                { length: rowCount },
                (_, r) => base + (r < extra ? 1 : 0),
            );
        },
    };
}
