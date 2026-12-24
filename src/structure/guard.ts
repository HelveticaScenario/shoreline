import { FORM_AHEAD, HOLE_AHEAD } from './holes';
import { parsePatch } from './parser';
import { bracketPairs, type Token, tokenize } from './tokens';

export interface TextEdit {
    readonly from: number;
    readonly to: number;
    readonly text: string;
}

export interface Guarded {
    readonly text: string;
    /** Where the caret stands after the edit. */
    readonly caret: number;
}

const PARTNERS: Readonly<Record<string, string>> = {
    '"': '"',
    "'": "'",
    '(': ')',
    '[': ']',
    '`': '`',
    '{': '}',
};

/** Marks that only mean something whole, by the character that starts them. */
const LONG_MARKS = [':=', '=>', '...', '==', '!=', '&&', '||'];

/**
 * Makes an edit so that it leaves no bracket, quote or longer mark in part: an
 * opening one brings its closing one, typing what is already there steps over
 * it, and deleting one of a pair leaves it standing. What is typed at a hole
 * takes its place. Returns null for an edit that still leaves text with no
 * place in a patch, which is not made at all.
 */
export function guardEdit(source: string, edit: TextEdit): Guarded | null {
    const attempts = waysToEdit(source, edit);
    return attempts.find(({ text }) => isWhole(text)) ?? null;
}

/** What an edit could mean, the likeliest first. */
export function waysToEdit(source: string, edit: TextEdit): Guarded[] {
    const { from, text, to } = edit;
    const isTyped = from === to && text.length === 1;
    const inside = isTyped ? markAround(source, from) : null;
    const step = isTyped ? stepOver(source, from, text) : null;
    if (step !== null || (inside && source[from] === text)) {
        return [{ caret: step ?? from + 1, text: source }];
    }
    const put = (added: string, after = '', start = from, end = to) => ({
        caret: start + added.length,
        text: source.slice(0, start) + added + after + source.slice(end),
    });
    const kept = keptMarks(source, edit);
    const closing = closingFor(text);
    const attempts = [put(text), put(text, kept)];
    const rest = source.slice(to);
    const hole = HOLE_AHEAD.exec(rest);
    if (hole) {
        const end = to + hole[0].length;
        const lead = hole[0].slice(0, -1);
        if (text === '') {
            const form = FORM_AHEAD.exec(rest);
            attempts.unshift(put('', '', from, end));
            if (form) {
                attempts.unshift(put('', '', from, to + form[0].length));
            }
        } else if (/^[^\s,)\]}]/.test(text)) {
            attempts.unshift(put(lead + text, '', from, end));
            attempts.push(put(lead + text, closing, from, end));
        } else {
            attempts.push(put(hole[0] + text, '', from, end));
        }
    }
    attempts.push(put(text, closing), put(text, closing + kept));
    if (isTyped) {
        attempts.push(...waysToType(source, from, text, inside));
        const isLineStart = /(?:^|\n)[ \t]*$/.test(source.slice(0, from));
        if (text === '/' && isLineStart && isCode(source, from)) {
            // A comment takes the rest of its line, so that moves down.
            attempts.unshift(put(text, '/'), put(text, '/\n'));
        }
    } else if (text === '') {
        const cut = markAround(source, from) ?? markAround(source, to);
        if (cut) {
            const start = Math.min(cut.start, from);
            attempts.push(put('', '', start, Math.max(cut.end, to)));
        }
    }
    const isNumber = inside && source[inside.start] === '.' && /\d/.test(text);
    if (isNumber) {
        // The first dot was that of a number.
        const end = inside.end + (source[inside.end] === '_' ? 1 : 0);
        attempts.unshift(put(`.${text}`, '', inside.start, end));
    }
    return attempts;
}

/** What one key could start or finish, by adding what comes with it. */
function waysToType(
    source: string,
    at: number,
    key: string,
    inside: Mark | null,
): Guarded[] {
    const put = (after: string, end = at, start = at) => ({
        caret: start + 1,
        text: source.slice(0, start) + key + after + source.slice(end),
    });
    const ways: Guarded[] = [];
    // Parameters are only that with what follows their bracket.
    const close = closeAround(source, at);
    if (close !== null && (key === ',' || key === '=')) {
        const rest = source.slice(at, close + 1);
        ways.push(put(`${rest} =`, close + 1), put(`${rest} =>`, close + 1));
        ways.push(put(`${rest} => _`, close + 1));
    }
    const long = LONG_MARKS.filter((mark) => mark.startsWith(key));
    ways.push(...long.map((mark) => put(mark.slice(1))));
    if (inside) {
        ways.push(put('', inside.end, inside.end));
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

/** Whether `at` is in code, rather than in text or a comment. */
export function isCode(source: string, at: number): boolean {
    return !tokenize(source).some(
        ({ end, kind, start }) =>
            (kind === 'str' && start < at && at < end) ||
            (kind === 'comment' && start < at && at <= end),
    );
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
export function isWhole(source: string): boolean {
    const tokens = tokenize(source);
    const pairs = bracketPairs(tokens);
    return (
        tokens.every(
            ({ closed, kind, text }, i) =>
                closed &&
                (kind !== 'punct' || !isBracket(text) || pairs.has(i)),
        ) && parsePatch(source).dropped.length === 0
    );
}

const isBracket = (text: string) => /^[()[\]{}]$/.test(text);

/** The closing marks that `text` opens and does not close, innermost first. */
function closingFor(text: string): string {
    const last = text.at(-1) ?? '';
    if (/^['"`]$/.test(text)) {
        return text;
    }
    const tokens = tokenize(text);
    const pairs = bracketPairs(tokens);
    const open = tokens.filter(
        ({ kind, text: mark }, i) =>
            kind === 'punct' && '([{'.includes(mark) && !pairs.has(i),
    );
    return open.length > 0 || last === '{'
        ? open
              .toReversed()
              .map(({ text: mark }) => PARTNERS[mark])
              .join('')
        : '';
}

/**
 * Where the caret goes when typing `key` only passes what is there already:
 * the end of brackets or text, or what follows parameters.
 */
function stepOver(source: string, at: number, key: string): number | null {
    const rest = source.slice(at);
    const after = /^\s*=>?/.exec(rest);
    if (key === '=' && after) {
        return at + after[0].indexOf('=') + 1;
    }
    if (key === ' ' && /^ (?:=|: _|_(?![\p{ID_Continue}$]))/u.test(rest)) {
        return at + 1;
    }
    const otherwise = /^\s*:(?= _)/.exec(rest);
    if (key === ':' && otherwise) {
        return at + otherwise[0].length;
    }
    if (/^[)\]}]$/.test(key) && HOLE_AHEAD.test(rest)) {
        const { length } = HOLE_AHEAD.exec(rest)![0];
        return stepOver(source, at + length, key);
    }
    const end = at + rest.search(/\S/);
    if (source[end] !== key) {
        return null;
    }
    const tokens = tokenize(source);
    const isInComment = tokens.some(
        ({ end: last, kind, start }) =>
            kind === 'comment' && start < at && at <= last,
    );
    if (isInComment) {
        return null;
    }
    const pairs = bracketPairs(tokens);
    const isEnd = tokens.some((token, i) => {
        if (token.kind !== 'str') {
            const isClose = /^[)\]}]$/.test(token.text) && pairs.has(i);
            return isClose && token.start === end;
        }
        const isLast = at === end && token.end === at + 1 && token.closed;
        const before = source.slice(token.start, at);
        const isFill =
            key === '}' &&
            token.end > at &&
            before.lastIndexOf('${') > before.lastIndexOf('}');
        return isLast || isFill;
    });
    return isEnd ? end + 1 : null;
}

/** The marks an edit deletes whose partners it leaves behind. */
function keptMarks(source: string, { from, to }: TextEdit): string {
    const tokens = tokenize(source);
    const pairs = bracketPairs(tokens);
    const isCut = (at: number) => from <= at && at < to;
    return tokens
        .flatMap((token: Token, i) => {
            if (token.kind === 'str') {
                const ends = [token.start, token.end - 1];
                return ends.filter(isCut).length === 1
                    ? [source[token.start]]
                    : [];
            }
            const partner = pairs.get(i);
            return partner !== undefined &&
                isCut(token.start) &&
                !isCut(tokens[partner].start)
                ? [token.text]
                : [];
        })
        .join('');
}
