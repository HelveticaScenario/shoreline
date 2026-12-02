/**
 * Source edits for the panel's lane-list controls: splitting the shared
 * list into per-lane copies, adding a copy of a lane's list, and
 * removing one (two remaining lists collapse back to the shared form).
 */
import { isNode } from '@shoreline/lang';

import {
    type CodeStyle,
    eolOf,
    fitsOnLine,
    indentAt,
    indentUnit,
    appendArrayElement,
} from '../dsl/listEdits';
import {
    addConfigProperty,
    appendResult,
    removeElement,
} from '../inlinePanel/sourceEdit';
import {
    type EqSourceEditResult,
    isPerLaneLiteral,
    locateSections,
    EQ_POSITIONALS,
} from './eqSourceLocate';

/** A change to the lane lists themselves. */
export type EqLaneOp =
    /** Shared list → two per-lane copies of it. */
    | { kind: 'split' }
    /** Append a copy of lane list `from`. */
    | { kind: 'addLane'; from: number }
    /** Remove lane list `index`; one remaining list becomes the shared form. */
    | { kind: 'removeLane'; index: number };

/** Shift every line after the first by `delta` indent units (±1). */
function reindent(text: string, unit: string, delta: 1 | -1): string {
    if (delta === 1) {
        return text.replace(/\n/g, `\n${unit}`);
    }
    const escaped = unit.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return text.replace(new RegExp(`\n${escaped}`, 'g'), '\n');
}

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
): EqSourceEditResult {
    const found = locateSections(source, anchor);
    if (!found.ok) {
        return found;
    }
    const { call, outer, parsed } = found;
    const perLane = outer !== null && isPerLaneLiteral(outer);
    const unit = indentUnit(layout);
    const nl = eolOf(source);

    if (op.kind === 'split') {
        if (perLane || listCount !== 0) {
            return { ok: false, reason: 'stale' };
        }
        if (!outer) {
            return appendResult(
                addConfigProperty(
                    parsed,
                    call,
                    EQ_POSITIONALS,
                    'sections: [[], []]',
                    layout,
                ),
            );
        }
        const start = outer.start;
        const list = source.slice(start, outer.end);
        const span = { end: outer.end, start };
        const inline = `[${list}, ${list}]`;
        if (
            !list.includes('\n') &&
            fitsOnLine(source, { newText: inline, span }, layout)
        ) {
            return { edit: { ...span, text: inline }, ok: true, skipped: [] };
        }
        const base = indentAt(source, start);
        const copy = `${base}${unit}${reindent(list, unit, 1)},`;
        return {
            edit: { ...span, text: `[${nl}${copy}${nl}${copy}${nl}${base}]` },
            ok: true,
            skipped: [],
        };
    }

    const outerElements =
        outer && Array.isArray(outer.elements) ? outer.elements : [];
    if (!outer || !perLane || outerElements.length !== listCount) {
        return { ok: false, reason: 'stale' };
    }
    if (op.kind === 'addLane') {
        const from = outerElements[op.from];
        if (!isNode(from) || from.type !== 'ArrayExpression') {
            return { ok: false, reason: 'unsupported' };
        }
        return appendResult(
            appendArrayElement(
                parsed,
                outer,
                source.slice(from.start, from.end),
            ),
        );
    }
    if (listCount === 2) {
        const keep = outerElements[op.index === 0 ? 1 : 0];
        if (!isNode(keep)) {
            return { ok: false, reason: 'unsupported' };
        }
        return {
            edit: {
                end: outer.end,
                start: outer.start,
                text: reindent(source.slice(keep.start, keep.end), unit, -1),
            },
            ok: true,
            skipped: [],
        };
    }
    return {
        edit: removeElement(outer, op.index),
        ok: true,
        skipped: [],
    };
}
