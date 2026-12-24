import { waysToComment, waysToUncomment } from './commentMarks';
import { FORM_AHEAD, HOLE_AHEAD } from './holes';
import {
    closeHere,
    closingFor,
    type Guarded,
    isClosed,
    isCode,
    keptMarks,
    put,
    stepOver,
    type TextEdit,
    waysToWrap,
    withoutEmptyPair,
} from './marks';
import { parsePatch } from './parser';
import { bracketPairs, type Token, tokenize } from './tokens';

/** Marks that only mean something whole, by the character that starts them. */
const LONG_MARKS = [':=', '=>', '...', '==', '!=', '&&', '||'];

/**
 * Makes an edit so that it leaves no bracket, quote or longer mark in part: an
 * opening one brings its closing one, or goes around the code after it, typing
 * what is already there steps over it, and deleting one of a pair leaves it
 * standing, or takes both when nothing is in them. What is typed at a hole
 * takes its place. Returns null for an edit that still leaves text with no
 * place in a patch.
 */
export function guardEdit(source: string, edit: TextEdit): Guarded | null {
    const attempts = waysToEdit(source, edit);
    return attempts.find(({ text }) => isWhole(text)) ?? null;
}

/** What an edit could mean, the likeliest first. */
export function waysToEdit(source: string, edit: TextEdit): Guarded[] {
    const { from, text, to } = edit;
    const isTyped = isKey(edit);
    const inside = isTyped ? markAround(source, from) : null;
    if (inside && source[from] === text) {
        return [{ caret: from + 1, text: source }];
    }
    const [first, ...others] = waysToMake(source, edit);
    if (first.text === source && isTyped) {
        return [first];
    }
    const attempts = [first, ...others];
    const hole = HOLE_AHEAD.exec(source.slice(to));
    const form = FORM_AHEAD.exec(source.slice(to));
    if (text === '' && form) {
        const end = to + form[0].length;
        attempts.unshift(put(source, { from, text, to: end }));
    } else if (hole && !takesHole(text) && !isLoose(source, from, hole[0])) {
        const kept = { from, text: hole[0] + text, to: to + hole[0].length };
        attempts.push(put(source, kept));
    }
    if (isTyped) {
        attempts.push(...waysToType(source, from, text, inside));
        const isLineStart = /(?:^|\n)[ \t]*$/.test(source.slice(0, from));
        if (text === '/' && isLineStart && isCode(source, from)) {
            // A comment takes the rest of its line, so that moves down.
            attempts.unshift(put(source, edit, '/'), put(source, edit, '/\n'));
        }
    } else if (text === '') {
        const cut = markAround(source, from) ?? markAround(source, to);
        if (cut) {
            const start = Math.min(cut.start, from);
            const end = Math.max(cut.end, to);
            attempts.push(put(source, { from: start, text, to: end }));
        }
    }
    const isNumber = inside && source[inside.start] === '.' && /\d/.test(text);
    if (isNumber) {
        // The first dot was that of a number.
        const end = inside.end + (source[inside.end] === '_' ? 1 : 0);
        const dotted = { from: inside.start, text: `.${text}`, to: end };
        attempts.unshift(put(source, dotted));
    }
    return attempts;
}

const isKey = ({ from, text, to }: TextEdit) =>
    from === to && text.length === 1;

/** Whether what is typed before a hole is what goes in it. */
const takesHole = (text: string) => /^[^\s,)\]}]/.test(text);

/** Whether a hole at `at` only keeps the word before it from what follows. */
const isLoose = (source: string, at: number, hole: string) =>
    hole === '_' && /[\p{ID_Continue}$]$/u.test(source.slice(0, at));

/**
 * The ways to make an edit that write nothing but what is typed and the marks
 * that go with it.
 */
export function waysToMake(source: string, edit: TextEdit): Guarded[] {
    const { from, text, to } = edit;
    const isTyped = isKey(edit);
    const step = isTyped ? stepOver(source, from, text) : null;
    if (step !== null) {
        return [{ caret: step, text: source }];
    }
    const isCut = text === '' && to - from === 1;
    const pair = isCut ? withoutEmptyPair(source, from) : null;
    const attempts = [
        ...(isTyped ? waysToComment(source, edit) : []),
        ...(isCut ? waysToUncomment(source, from) : []),
        ...(pair ? [pair] : []),
    ];
    const kept = keptMarks(source, edit);
    const closing = closingFor(text);
    const hole = HOLE_AHEAD.exec(source.slice(to));
    const isFilled =
        hole &&
        (text === '' || takesHole(text) || isLoose(source, from, hole[0]));
    if (isFilled) {
        const lead = text === '' ? '' : hole[0].slice(0, -1);
        const filled = { from, text: lead + text, to: to + hole[0].length };
        attempts.push(put(source, filled), put(source, filled, closing));
    }
    attempts.push(put(source, edit), put(source, edit, kept));
    if (isTyped) {
        const closed = closeHere(source, from, text);
        attempts.push(
            ...(isCode(source, from) ? waysToWrap(source, from, text) : []),
            ...(closed ? [closed] : []),
        );
    }
    attempts.push(
        put(source, edit, closing),
        put(source, edit, closing + kept),
    );
    return attempts;
}

/** What one key could start or finish, by adding what comes with it. */
function waysToType(
    source: string,
    at: number,
    key: string,
    inside: Mark | null,
): Guarded[] {
    const typed = (after: string, end = at, start = at) =>
        put(source, { from: start, text: key, to: end }, after);
    const ways: Guarded[] = [];
    // Parameters are only that with what follows their bracket.
    const close = closeAround(source, at);
    if (close !== null && (key === ',' || key === '=')) {
        const rest = source.slice(at, close + 1);
        ways.push(typed(`${rest} =>`, close + 1));
        ways.push(typed(`${rest} => _`, close + 1));
    }
    const long = LONG_MARKS.filter((mark) => mark.startsWith(key));
    ways.push(...long.map((mark) => typed(mark.slice(1))));
    if (inside) {
        ways.push(typed('', inside.end, inside.end));
    }
    return ways;
}

/** Where the brackets around `at` close, if they are parentheses. */
function closeAround(source: string, at: number): number | null {
    const tokens = tokenize(source);
    const inner = [...bracketPairs(tokens)]
        .map(([open, close]) => [tokens[open], tokens[close]])
        .filter(([open, close]) => open.end <= at && at <= close.start)
        .reduce<Token[] | null>(
            (best, pair) =>
                best && best[0].start > pair[0].start ? best : pair,
            null,
        );
    return inner?.[0].text === '(' ? inner[1].start : null;
}

interface Mark {
    readonly start: number;
    readonly end: number;
}

/** The longer mark that `at` is in the middle of. */
export function markAround(source: string, at: number): Mark | null {
    for (const mark of [...LONG_MARKS, '//']) {
        for (let k = 1; k < mark.length; k += 1) {
            if (k <= at && source.startsWith(mark, at - k)) {
                return { end: at - k + mark.length, start: at - k };
            }
        }
    }
    return null;
}

/** Whether every character of `source` has a place, with nothing left open. */
export const isWhole = (source: string): boolean =>
    isClosed(source) && parsePatch(source).dropped.length === 0;
