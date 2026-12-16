/**
 * Source edits for the panel's lane-list controls: splitting the shared
 * list into per-lane copies, adding a copy of a lane's list, and
 * removing one (two remaining lists collapse back to the shared form).
 */
import type { PatchDialect } from '../dialect';
import { spanOf } from '../spans';
import { addConfigProperty } from './callEdits';
import {
    EQ_POSITIONALS,
    isPerLaneLiteral,
    locateSections,
} from './eqSourceLocate';
import {
    appendArrayElement,
    indentUnit,
    rewriteArray,
    type CodeStyle,
} from './listEdits';
import { elementsOf, removeElement } from './nodeLists';
import { edited, type SourceEditResult } from './panelEdit';
import { dedentLines, indentLines } from '../statementFormat';

/** A change to the lane lists themselves. */
export type EqLaneOp =
    /** Shared list → two per-lane copies of it. */
    | { kind: 'split' }
    /** Append a copy of lane list `from`. */
    | { kind: 'addLane'; from: number }
    /** Remove lane list `index`; one remaining list becomes the shared form. */
    | { kind: 'removeLane'; index: number };

/**
 * Compute the edit for a lane-list op. `listCount` is the number of
 * lane lists the panel holds, 0 for the shared form.
 */
export function computeEqLaneEdit(
    source: string,
    anchor: number,
    listCount: number,
    op: EqLaneOp,
    layout: CodeStyle,
    dialect?: PatchDialect,
): SourceEditResult {
    const found = locateSections(source, anchor, dialect);
    if (!found.ok) {
        return found;
    }
    const { call, outer, parsed } = found;
    const perLane = outer !== null && isPerLaneLiteral(outer);
    const unit = indentUnit(layout);

    if (op.kind === 'split') {
        if (perLane || listCount !== 0) {
            return { ok: false, reason: 'stale' };
        }
        if (!outer) {
            return edited(
                addConfigProperty(
                    parsed,
                    call,
                    EQ_POSITIONALS,
                    'sections: [[], []]',
                    layout,
                ),
            );
        }
        const copy = indentLines(source.slice(outer.start, outer.end), unit);
        return edited(rewriteArray(source, outer, [copy, copy], layout));
    }

    const outerElements = outer ? elementsOf(outer) : [];
    if (!outer || !perLane || outerElements.length !== listCount) {
        return { ok: false, reason: 'stale' };
    }
    if (op.kind === 'addLane') {
        const from = outerElements[op.from];
        if (from?.type !== 'ArrayExpression') {
            return { ok: false, reason: 'unsupported' };
        }
        return edited(
            appendArrayElement(
                parsed,
                outer,
                source.slice(from.start, from.end),
            ),
        );
    }
    if (listCount === 2) {
        const keep = outerElements[op.index === 0 ? 1 : 0];
        if (!keep) {
            return { ok: false, reason: 'unsupported' };
        }
        const text = dedentLines(source.slice(keep.start, keep.end), unit);
        return edited({ ...spanOf(outer), text });
    }
    return edited(removeElement(source, outer, op.index));
}
