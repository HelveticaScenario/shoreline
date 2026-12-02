/**
 * Finding an EQ call in the source and the list literals the panel edits.
 * Each edit parses the current document and finds the call by the offset of
 * its callee — `$eq` itself, or the `eq` of a `.eq(...)` chain (the
 * panel's tracked anchor) — then its config's `sections`: the array itself,
 * or one lane's nested array.
 */
import {
    isNode,
    parseShoreline,
    type ParseResult,
    type ShorelineNode,
} from '@shoreline/lang';

import {
    type SourceEditResult,
    configOf,
    findCallAt,
    findProperty,
    isAssignedProperty,
} from '../inlinePanel/sourceEdit';
import type { EqField } from './eqPanelModel';

/** The section list an op addresses, with the shape the panel expects. */
export interface EqListTarget {
    /** Lane list index, or null for the shared (one-list) form. */
    list: number | null;
    /** Lane lists in the per-lane form (ignored when shared). */
    listCount: number;
    /** Sections in the addressed list before the op. */
    count: number;
}

export type EqSourceEditResult = SourceEditResult<EqField>;

/** `$eq`'s positional arguments before its config: the input. */
export const EQ_POSITIONALS = 1;

export type Located =
    | { ok: true; parsed: ParseResult; sections: ShorelineNode }
    /** No `sections` yet: an empty shared list, added on the first append. */
    | {
          ok: true;
          parsed: ParseResult;
          sections: null;
          call: ShorelineNode;
      }
    | { ok: false; reason: 'stale' | 'unsupported' };

export type LocatedSections =
    | {
          ok: true;
          parsed: ParseResult;
          call: ShorelineNode;
          /** The `sections` array literal, or null when absent. */
          outer: ShorelineNode | null;
      }
    | { ok: false; reason: 'stale' | 'unsupported' };

/** Find the call and its config's sections. */
export function locateSections(
    source: string,
    anchor: number,
): LocatedSections {
    const parsed = parseShoreline(source, { recover: true });
    const call = findCallAt(parsed, anchor, '$eq');
    if (!call) {
        return { ok: false, reason: 'stale' };
    }
    const config = configOf(call, EQ_POSITIONALS);
    const prop = config && findProperty(config, 'sections');
    if (!prop) {
        return { call, ok: true, outer: null, parsed };
    }
    const outer = isAssignedProperty(prop)
        ? (prop.value as ShorelineNode)
        : null;
    if (!outer || outer.type !== 'ArrayExpression') {
        return { ok: false, reason: 'unsupported' };
    }
    return { call, ok: true, outer, parsed };
}

export function isPerLaneLiteral(outer: ShorelineNode): boolean {
    const first = Array.isArray(outer.elements) ? outer.elements[0] : undefined;
    return isNode(first) && first.type === 'ArrayExpression';
}

/** Find the addressed list literal, checking it has the expected shape. */
export function locate(
    source: string,
    anchor: number,
    target: EqListTarget,
): Located {
    const found = locateSections(source, anchor);
    if (!found.ok) {
        return found;
    }
    const { call, outer, parsed } = found;
    if (!outer) {
        return target.list === null && target.count === 0
            ? { call, ok: true, parsed, sections: null }
            : { ok: false, reason: 'stale' };
    }
    const outerElements = Array.isArray(outer.elements) ? outer.elements : [];
    let list = outer;
    if (target.list !== null) {
        if (outerElements.length !== target.listCount) {
            return { ok: false, reason: 'stale' };
        }
        const inner = outerElements[target.list];
        if (!isNode(inner) || inner.type !== 'ArrayExpression') {
            return { ok: false, reason: 'unsupported' };
        }
        list = inner;
    } else if (isPerLaneLiteral(outer)) {
        return { ok: false, reason: 'stale' };
    }
    const listElements = Array.isArray(list.elements) ? list.elements : [];
    if (listElements.length !== target.count) {
        return { ok: false, reason: 'stale' };
    }
    return { ok: true, parsed, sections: list };
}
