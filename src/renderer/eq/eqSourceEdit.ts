/**
 * Source edits for the panel's section controls: a section's property
 * values, an appended section (adding `sections` when absent), or a removed
 * one. Only literal values are rewritten; a section property holding any
 * other expression is left alone and reported as skipped.
 */
import { isNode, stringLiteral, type ShorelineNode } from '@shoreline/lang';

import type { EqField } from './eqPanelModel';
import {
    type CodeStyle,
    appendArrayElement,
    appendObjectProperty,
} from '../dsl/listEdits';
import {
    type FieldLiteral,
    addConfigProperty,
    applyTextEdit,
    appendResult,
    asTextEdit,
    diffEdit,
    findProperty,
    isAssignedProperty,
    isRewritableLiteral,
    removeElement,
} from '../inlinePanel/sourceEdit';
import {
    type EqListTarget,
    type EqSourceEditResult,
    locate,
    EQ_POSITIONALS,
} from './eqSourceLocate';

export type EqSourceOp =
    | {
          kind: 'set';
          index: number;
          fields: Partial<Record<EqField, FieldLiteral>>;
      }
    | { kind: 'add'; fields: Partial<Record<EqField, FieldLiteral>> }
    | { kind: 'remove'; index: number };

/** Source order of fields within a written section. */
const FIELD_ORDER: EqField[] = ['type', 'freq', 'gain', 'q'];

/** Set one field of section `index`, or report it unwritable. */
function setField(
    source: string,
    anchor: number,
    target: EqListTarget,
    index: number,
    field: EqField,
    literal: FieldLiteral,
    layout: CodeStyle,
): { source: string } | { skipped: true } | { fail: 'stale' | 'unsupported' } {
    const loc = locate(source, anchor, target);
    if (!loc.ok) {
        return { fail: loc.reason };
    }
    if (!loc.sections) {
        return { fail: 'stale' };
    }
    const elements = Array.isArray(loc.sections.elements)
        ? loc.sections.elements
        : [];
    const element = elements[index];
    if (!isNode(element) || element.type !== 'ObjectExpression') {
        return { skipped: true };
    }
    const prop = findProperty(element, field);
    if (prop) {
        if (!isAssignedProperty(prop)) {
            return { skipped: true };
        }
        const init = prop.value as ShorelineNode;
        if (!isRewritableLiteral(init)) {
            return { skipped: true };
        }
        const start = init.start;
        const quote =
            stringLiteral(init, true) !== null ? source[start] : layout.quote;
        return {
            source: applyTextEdit(source, {
                end: init.end,
                start,
                text: literal(quote),
            }),
        };
    }
    const insert = appendObjectProperty(
        loc.parsed,
        element,
        `${field}: ${literal(layout.quote)}`,
        layout,
    );
    return insert
        ? { source: applyTextEdit(source, asTextEdit(insert)) }
        : { skipped: true };
}

/** Section object literal text for an appended section. */
function sectionText(
    fields: Partial<Record<EqField, FieldLiteral>>,
    layout: CodeStyle,
): string {
    const pad = layout.bracketSpacing ? ' ' : '';
    const props = FIELD_ORDER.filter((f) => fields[f] !== undefined).map(
        (f) => `${f}: ${fields[f]!(layout.quote)}`,
    );
    return `{${pad}${props.join(', ')}${pad}}`;
}

/**
 * Compute the edit for `op` on the list `target` of the EQ call anchored at
 * `anchor`. A list whose shape differs from `target` means the code diverged
 * by hand and indices are unsafe.
 */
export function computeEqSourceEdit(
    source: string,
    anchor: number,
    target: EqListTarget,
    op: EqSourceOp,
    layout: CodeStyle,
): EqSourceEditResult {
    if (op.kind === 'set') {
        let current = source;
        const skipped: EqField[] = [];
        for (const field of FIELD_ORDER) {
            const literal = op.fields[field];
            if (!literal) {
                continue;
            }
            const res = setField(
                current,
                anchor,
                target,
                op.index,
                field,
                literal,
                layout,
            );
            if ('fail' in res) {
                return { ok: false, reason: res.fail };
            }
            if ('skipped' in res) {
                skipped.push(field);
            } else {
                current = res.source;
            }
        }
        return { edit: diffEdit(source, current), ok: true, skipped };
    }

    const loc = locate(source, anchor, target);
    if (!loc.ok) {
        return loc;
    }
    if (op.kind === 'add') {
        const text = sectionText(op.fields, layout);
        if (!loc.sections) {
            return appendResult(
                addConfigProperty(
                    loc.parsed,
                    loc.call,
                    EQ_POSITIONALS,
                    `sections: [${text}]`,
                    layout,
                ),
            );
        }
        return appendResult(appendArrayElement(loc.parsed, loc.sections, text));
    }
    return {
        edit: loc.sections ? removeElement(loc.sections, op.index) : null,
        ok: true,
        skipped: [],
    };
}
