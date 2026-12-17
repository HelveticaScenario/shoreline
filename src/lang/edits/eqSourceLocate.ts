/**
 * Finding an EQ call in the source and the list literals the panel edits.
 * Each edit parses the current document and finds the call by the offset of
 * its callee — `$eq` itself, or the `eq` of a `.eq(...)` chain (the
 * panel's tracked anchor) — then its config's `sections`: the array itself,
 * or one lane's nested array.
 */
import type { ShorelineNode } from '../ast';
import type { PatchDialect } from '../dialect';
import type { ParseResult } from '../parser';
import { configOf, locateCall } from './callEdits';
import { assignedValue, elementsOf, findProperty } from './nodeLists';

/** The section list an op addresses, with the shape the panel expects. */
export interface EqListTarget {
    /** Lane list index, or null for the shared (one-list) form. */
    list: number | null;
    /** Lane lists in the per-lane form (ignored when shared). */
    listCount: number;
    /** Sections in the addressed list before the op. */
    count: number;
}

/** `$eq`'s positional arguments before its config: the input. */
export const EQ_POSITIONALS = 1;

type Failed = { ok: false; reason: 'stale' | 'unsupported' };

interface FoundCall {
    ok: true;
    parsed: ParseResult;
    call: ShorelineNode;
}

/** Find the call and its config's `sections` array, null when it has none. */
export function locateSections(
    source: string,
    anchor: number,
    dialect?: PatchDialect,
): (FoundCall & { outer: ShorelineNode | null }) | Failed {
    const found = locateCall(source, anchor, '$eq', dialect);
    if (!found.ok) {
        return found;
    }
    const { call, parsed } = found;
    const config = configOf(call, EQ_POSITIONALS);
    const prop = config && findProperty(config, 'sections');
    if (!prop) {
        return { call, ok: true, outer: null, parsed };
    }
    const outer = assignedValue(prop);
    if (!outer || outer.type !== 'ArrayExpression') {
        return { ok: false, reason: 'unsupported' };
    }
    return { call, ok: true, outer, parsed };
}

export function isPerLaneLiteral(outer: ShorelineNode): boolean {
    return elementsOf(outer).at(0)?.type === 'ArrayExpression';
}

/**
 * Find the addressed list literal, checking it has the expected shape. Null
 * when there are no `sections` yet: an empty shared list, added on the first
 * append.
 */
export function locateEqList(
    source: string,
    anchor: number,
    target: EqListTarget,
    dialect?: PatchDialect,
): (FoundCall & { sections: ShorelineNode | null }) | Failed {
    const found = locateSections(source, anchor, dialect);
    if (!found.ok) {
        return found;
    }
    const { call, outer, parsed } = found;
    if (!outer) {
        return target.list === null && target.count === 0
            ? { call, ok: true, parsed, sections: null }
            : { ok: false, reason: 'stale' };
    }
    const outerElements = elementsOf(outer);
    let list = outer;
    if (target.list !== null) {
        if (outerElements.length !== target.listCount) {
            return { ok: false, reason: 'stale' };
        }
        const inner = outerElements[target.list];
        if (inner?.type !== 'ArrayExpression') {
            return { ok: false, reason: 'unsupported' };
        }
        list = inner;
    } else if (isPerLaneLiteral(outer)) {
        return { ok: false, reason: 'stale' };
    }
    if (elementsOf(list).length !== target.count) {
        return { ok: false, reason: 'stale' };
    }
    return { call, ok: true, parsed, sections: list };
}
