/**
 * Finding an EQ call in the source and the list literals the panel edits.
 * Each edit parses the current document and finds the call by the offset of
 * its callee — `$eq` itself, or the `eq` of a `.eq(...)` chain (the
 * panel's tracked anchor) — then its config's `sections`: the array itself,
 * or one lane's nested array.
 */
import ts from 'typescript';

import { parseDsl } from '../../shared/dsl/ast/parse';
import {
    type SourceEditResult,
    configOf,
    findCallAt,
    findProperty,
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
    | { ok: true; sf: ts.SourceFile; sections: ts.ArrayLiteralExpression }
    /** No `sections` yet: an empty shared list, added on the first append. */
    | {
          ok: true;
          sf: ts.SourceFile;
          sections: null;
          call: ts.CallExpression;
      }
    | { ok: false; reason: 'stale' | 'unsupported' };

export type LocatedSections =
    | {
          ok: true;
          sf: ts.SourceFile;
          call: ts.CallExpression;
          /** The `sections` array literal, or null when absent. */
          outer: ts.ArrayLiteralExpression | null;
      }
    | { ok: false; reason: 'stale' | 'unsupported' };

/** Find the call and its config's sections. */
export function locateSections(
    source: string,
    anchor: number,
): LocatedSections {
    const sf = parseDsl(source);
    const call = findCallAt(sf, anchor, '$eq');
    if (!call) {
        return { ok: false, reason: 'stale' };
    }
    const config = configOf(call, EQ_POSITIONALS);
    const prop = config && findProperty(config, 'sections');
    if (!prop) {
        return { call, ok: true, outer: null, sf };
    }
    const outer = ts.isPropertyAssignment(prop) ? prop.initializer : null;
    if (!outer || !ts.isArrayLiteralExpression(outer)) {
        return { ok: false, reason: 'unsupported' };
    }
    return { call, ok: true, outer, sf };
}

export function isPerLaneLiteral(outer: ts.ArrayLiteralExpression): boolean {
    const first = outer.elements[0];
    return first !== undefined && ts.isArrayLiteralExpression(first);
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
    const { call, outer, sf } = found;
    if (!outer) {
        return target.list === null && target.count === 0
            ? { call, ok: true, sections: null, sf }
            : { ok: false, reason: 'stale' };
    }
    let list = outer;
    if (target.list !== null) {
        if (outer.elements.length !== target.listCount) {
            return { ok: false, reason: 'stale' };
        }
        const inner = outer.elements[target.list];
        if (!ts.isArrayLiteralExpression(inner)) {
            return { ok: false, reason: 'unsupported' };
        }
        list = inner;
    } else if (isPerLaneLiteral(outer)) {
        return { ok: false, reason: 'stale' };
    }
    if (list.elements.length !== target.count) {
        return { ok: false, reason: 'stale' };
    }
    return { ok: true, sections: list, sf };
}
