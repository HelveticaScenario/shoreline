/**
 * Source edits for the EQ panel's section controls: the literals a drag
 * writes, a property added to a section, an appended section (adding
 * `sections` when absent), or a removed one.
 */
import type { ShorelineNode } from '../ast';
import { isRewritableLiteral } from '../astLiterals';
import type { PatchDialect } from '../dialect';
import { spanOf, type SourceSpan } from '../spans';
import { addConfigProperty } from './callEdits';
import {
    type EqListTarget,
    EQ_POSITIONALS,
    locateEqList,
} from './eqSourceLocate';
import {
    appendArrayElement,
    appendObjectProperty,
    objectText,
    type CodeStyle,
} from './listEdits';
import {
    assignedValue,
    elementsOf,
    findProperty,
    removeElement,
} from './nodeLists';
import { edited, type FieldLiteral, type SourceEditResult } from './panelEdit';

/** Panel-editable fields of a section. */
export type EqField = 'type' | 'freq' | 'gain' | 'q';

export type EqSourceOp =
    /** Write a field the section does not hold. */
    | { kind: 'set'; index: number; field: EqField; text: FieldLiteral }
    | { kind: 'add'; fields: Partial<Record<EqField, FieldLiteral>> }
    | { kind: 'remove'; index: number };

/** Source order of fields within a written section. */
const FIELD_ORDER: EqField[] = ['type', 'freq', 'gain', 'q'];

/** The text of a section that holds `fields`. */
function sectionText(
    fields: Partial<Record<EqField, FieldLiteral>>,
    layout: CodeStyle,
): string {
    const props = FIELD_ORDER.flatMap((field) => {
        const literal = fields[field];
        return literal ? `${field}: ${literal(layout.quote)}` : [];
    });
    return objectText(props, layout);
}

function sectionAt(list: ShorelineNode | null, index: number) {
    const section = list && elementsOf(list).at(index);
    return section?.type === 'ObjectExpression' ? section : null;
}

/** Where the EQ call at `anchor` holds each of `fields` as a literal. */
export function eqLiteralSpans(
    source: string,
    anchor: number,
    fields: readonly {
        key: string;
        target: EqListTarget;
        index: number;
        field: EqField;
    }[],
    dialect?: PatchDialect,
): Map<string, SourceSpan> {
    const spans = new Map<string, SourceSpan>();
    for (const { field, index, key, target } of fields) {
        const found = locateEqList(source, anchor, target, dialect);
        const section = found.ok ? sectionAt(found.sections, index) : null;
        const prop = section && findProperty(section, field);
        const value = prop && assignedValue(prop);
        if (value && isRewritableLiteral(value)) {
            spans.set(key, spanOf(value));
        }
    }
    return spans;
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
    dialect?: PatchDialect,
): SourceEditResult {
    const loc = locateEqList(source, anchor, target, dialect);
    if (!loc.ok) {
        return loc;
    }
    const { call, parsed, sections } = loc;
    if (op.kind === 'set') {
        const section = sectionAt(sections, op.index);
        const isAbsent = section && !findProperty(section, op.field);
        const prop = `${op.field}: ${op.text(layout.quote)}`;
        return edited(
            isAbsent
                ? appendObjectProperty(parsed, section, prop, layout)
                : null,
            'skipped',
        );
    }
    if (op.kind === 'add') {
        const text = sectionText(op.fields, layout);
        const config = `sections: [${text}]`;
        return edited(
            sections
                ? appendArrayElement(parsed, sections, text)
                : addConfigProperty(
                      parsed,
                      call,
                      EQ_POSITIONALS,
                      config,
                      layout,
                  ),
        );
    }
    return edited(sections && removeElement(source, sections, op.index));
}
