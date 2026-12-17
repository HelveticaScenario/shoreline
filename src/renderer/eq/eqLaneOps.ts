/**
 * The panel's lane-list controls: switch the edited list, add a copy of
 * it (the shared form splits into two), or remove one (a single remaining
 * list becomes the shared form). Like section adds and removes, they change
 * the engine only once the code holds the change.
 */
import { computeEqLaneEdit, type EqLaneOp } from '@shoreline/lang';
import { indexAfterRemoval } from '../inlinePanel/codeWriter';
import { eqWriter } from './eqCodeWriter';
import { MAX_EQ_LANE_LISTS } from './eqMath';
import { isPerLane, sectionLists } from './eqPanelModel';
import {
    type EqPanelContext,
    moveGhosts,
    type PanelRuntime,
    parseSectionKey,
    sectionKey,
} from './eqPanelRuntime';

export function selectLane(
    ctx: EqPanelContext,
    panel: PanelRuntime,
    list: number,
): void {
    if (list === panel.lane || list >= sectionLists(panel.params).length) {
        return;
    }
    eqWriter.flush(ctx, panel, true);
    showLane(panel, list);
    ctx.render(panel);
}

function showLane(panel: PanelRuntime, list: number): void {
    panel.lane = list;
    panel.selected = null;
    panel.spectrum.reset();
}

function structural(
    ctx: EqPanelContext,
    panel: PanelRuntime,
    op: EqLaneOp,
    apply: () => void,
): void {
    const listCount = isPerLane(panel.params)
        ? sectionLists(panel.params).length
        : 0;
    eqWriter.structural(
        ctx,
        panel,
        (source, anchor, layout, dialect) =>
            computeEqLaneEdit(source, anchor, listCount, op, layout, dialect),
        () => {
            apply();
            panel.live = null;
        },
        (anchor) => ({
            anchorOffset: anchor.anchorOffset,
            anchorRelPos: anchor.anchorRelPos,
            bufferPath: anchor.bufferPath,
            kind: 'eq',
            laneOp: { listCount, op },
            ops: [],
            target: { count: 0, list: null, listCount },
        }),
    );
}

/**
 * Add a lane list copying the edited one; the shared form splits into
 * two copies. Code-only values travel with the copy, since the code copy
 * carries them.
 */
export function addLane(ctx: EqPanelContext, panel: PanelRuntime): void {
    const lists = sectionLists(panel.params);
    const perLane = isPerLane(panel.params);
    if (lists.length >= MAX_EQ_LANE_LISTS) {
        return;
    }
    const from = perLane ? panel.lane : 0;
    const op: EqLaneOp = perLane
        ? { from, kind: 'addLane' }
        : { kind: 'split' };
    structural(ctx, panel, op, () => {
        const added = lists.length;
        panel.params.sections = [...lists, structuredClone(lists[from])];
        for (const [key, g] of [...panel.ghosts]) {
            const at = parseSectionKey(key);
            if (at.list === from) {
                panel.ghosts.set(sectionKey(added, at.index), { ...g });
            }
        }
        showLane(panel, added);
    });
}

/** Remove lane list `list`; a single remaining list becomes shared. */
export function removeLane(
    ctx: EqPanelContext,
    panel: PanelRuntime,
    list: number,
): void {
    const lists = sectionLists(panel.params);
    if (!isPerLane(panel.params) || list < 0 || list >= lists.length) {
        return;
    }
    structural(ctx, panel, { index: list, kind: 'removeLane' }, () => {
        const rest = lists.filter((_, l) => l !== list);
        panel.params.sections = rest.length === 1 ? rest[0] : rest;
        moveGhosts(panel, (at, index) => {
            const kept = indexAfterRemoval(at, list);
            return kept === null ? null : [kept, index];
        });
        showLane(
            panel,
            Math.min(
                panel.lane > list ? panel.lane - 1 : panel.lane,
                rest.length - 1,
            ),
        );
    });
}
