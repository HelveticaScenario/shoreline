import { outerRange } from '../ast';
import type { NodeList } from './nodeLists';
import { mapCode, withoutComments } from './sourceText';

/** A comma before `gap`, which has none, spaced from what follows. */
function oneComma(gap: string): string {
    return gap === '' || /^\S/.test(gap) ? `, ${gap}` : `,${gap}`;
}

/** `gap` with every comma after its first `kept` removed, comments
 *  untouched, so a comment stays on the side of the comma it was written on. */
function keepCommas(gap: string, kept: number): string {
    let seen = 0;
    return mapCode(gap, (code) =>
        code.replace(/,/g, () => (seen++ < kept ? ',' : '')),
    );
}

/** A type assertion that the loose parser reads as list elements. */
const ASSERTION = /^(?:as|satisfies)$/;

/**
 * The contents of a list that does not parse, with the right number of commas
 * in every gap: none before the first element, one between two, and at most
 * one after the last, plus one for each array hole. Null when every gap is
 * right, when one holds anything but whitespace, commas and comments, or when
 * what looks like an element may be part of the one before it.
 */
export function separatorRepair(
    source: string,
    { close, elements, holes, open }: NodeList,
): string | null {
    let changed = false;
    let text = '';
    let at = open;
    for (let i = 0; i <= elements.length; i++) {
        const element = i < elements.length ? outerRange(elements[i]) : null;
        const gap = source.slice(at, element?.start ?? close);
        const code = withoutComments(gap);
        if (!/^[\s,]*$/.test(code)) {
            return null;
        }
        const written = element ? source.slice(element.start, element.end) : '';
        const commas = code.split(',').length - 1;
        const needed = holes[i] + (i > 0 && element ? 1 : 0);
        const allowed = needed + (i > 0 && !element ? 1 : 0);
        if (commas >= needed && commas <= allowed) {
            text += gap;
        } else {
            changed = true;
            if (commas > allowed) {
                text += keepCommas(gap, allowed);
            } else if (ASSERTION.test(written)) {
                return null;
            } else {
                text += oneComma(gap);
            }
        }
        text += written;
        at = element?.end ?? close;
    }
    return changed ? text : null;
}
