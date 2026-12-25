import { applyEdit, applyEdits, type SourceSpan } from '@shoreline/lang';
import type { FieldLiteral, SourceEditResult } from '../panelEdit';

/** A patch whose `$eq` call has a list of two sections on lines of their own. */
export const EQ_PATCH = `const x = $eq($saw('c2'), {
    sections: [
        { type: 'lowShelf', freq: "150hz", gain: 3 },
        { freq: '1000hz', gain: -6, q: 2 }, // mids
    ],
    ui: true,
});
out: x
`;

/** The EQ panel's anchor: the `$eq` callee, or the `eq` of a `.eq(` chain. */
export function eqAnchor(source: string): number {
    const call = source.lastIndexOf('$eq(');
    return call < 0 ? source.search(/(?<=\.)eq\b/) : call;
}

/** `source` after a panel's edit, which must be one the panel can make. */
export function panelEdited(source: string, result: SourceEditResult): string {
    if (!result.ok) {
        throw new Error(result.reason);
    }
    return result.edit ? applyEdit(source, result.edit) : source;
}

/** `source` with the literals at `spans` given the text `text`. */
export function rewritten(
    source: string,
    spans: ReadonlyMap<string, SourceSpan>,
    text: FieldLiteral,
): string {
    const edits = [...spans.values()].map((span) => ({
        ...span,
        text: text(source[span.start]),
    }));
    return applyEdits(source, edits).text;
}

/** Text beside a panel's edit that a strict parse refuses: what goes before
 *  the edited statement, and what goes after it. */
export const BROKEN_BESIDE: [name: string, before: string, after: string][] = [
    ['an unfinished call below', '', '\nfoo('],
    ['two declarations of one name', 'const a = 1\nconst a = 2\n', ''],
];

/** `BROKEN_BESIDE`, and an unfinished call around the edited call. */
export const BROKEN_AROUND_CALL: typeof BROKEN_BESIDE = [
    ...BROKEN_BESIDE,
    ['an unfinished call around it', 'foo(', ''],
];
