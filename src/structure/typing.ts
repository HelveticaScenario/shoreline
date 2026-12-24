import { parseShoreline } from '@shoreline/lang';
import {
    type Guarded,
    isCode,
    markAround,
    type TextEdit,
    waysToEdit,
} from './guard';

/** What can stand in for code an edit leaves out, at the caret. */
const FILLS = ['', '_', '_ : _'];

/**
 * Makes an edit to a patch that parses so that it still does, with a `_` where
 * code is missing. Statements the edit does not touch stay what they are.
 * Returns null for an edit that no patch could take. A patch that does not
 * parse takes any edit.
 */
export function typeInPatch(source: string, edit: TextEdit): Guarded | null {
    const { from, text, to } = edit;
    const statements = statementsOf(source);
    if (!statements) {
        return {
            caret: from + text.length,
            text: source.slice(0, from) + text + source.slice(to),
        };
    }
    const start = statements.findLast((s) => s.start <= from)?.start ?? 0;
    const end = statements.find((s) => s.start > to)?.start ?? source.length;
    const region = source.slice(start, end);
    const local = { from: from - start, text, to: to - start };
    // Neither end of the part that changes may join what is beside it.
    const fits = (attempt: string) => {
        const edges = [start, start + attempt.length];
        return (
            statementsOf(attempt) !== null &&
            statementsOf(
                source.slice(0, start) + attempt + source.slice(end),
            )?.every((s) => !edges.some((at) => s.start < at && at < s.end))
        );
    };
    const isQuestion = text === '?' && from === to && isCode(source, from);
    const ways = [
        ...waysToDeclare(region, local),
        ...waysToEdit(region, local),
    ];
    const accept = (caret: number, attempt: string) =>
        fits(attempt)
            ? {
                  caret: start + caret,
                  text: source.slice(0, start) + attempt + source.slice(end),
              }
            : null;
    for (const fill of isQuestion ? FILLS.toReversed() : FILLS) {
        for (const { caret, text: way } of ways) {
            const made = accept(caret, insert(way, caret, fill));
            if (made) {
                return made;
            }
        }
    }
    // A mark such as `=>` may still lack what comes after it.
    for (const { caret, text: way } of ways) {
        const mark = markAround(way, caret);
        const made = mark && accept(caret, insert(way, mark.end, '_'));
        if (made) {
            return made;
        }
    }
    return null;
}

const insert = (source: string, at: number, text: string) =>
    source.slice(0, at) + text + source.slice(at);

/** A space after a declaration word asks for its name and value. */
function waysToDeclare(
    source: string,
    { from, text, to }: TextEdit,
): Guarded[] {
    const isWord = /(?:^|[\s;{])(?:const|let|var)$/.test(source.slice(0, from));
    const rest = source.slice(to);
    if (text !== ' ' || from !== to || !isWord || !/^_?(?:\s|$)/.test(rest)) {
        return [];
    }
    return [
        {
            caret: from + 1,
            text: `${source.slice(0, from)} _ = _${rest.replace(/^_?(?: = _)?/, '')}`,
        },
    ];
}

interface Span {
    readonly start: number;
    readonly end: number;
}

/** Each statement of a patch, or null if it does not parse. */
function statementsOf(source: string): readonly Span[] | null {
    const { program, recovered } = parseShoreline(source, { cache: false });
    return recovered ? null : program.body;
}

/** Whether a patch has no syntax error. */
export const parses = (source: string) => statementsOf(source) !== null;
