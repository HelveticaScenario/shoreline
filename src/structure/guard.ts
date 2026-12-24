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
const LONG_MARKS = [':=', '=>', '//', '...', '==', '!=', '&&', '||'];

/**
 * Makes an edit so that it leaves no bracket, quote or longer mark in part: an
 * opening one brings its closing one, typing what is already there steps over
 * it, and deleting one of a pair leaves it standing. What is typed at a hole
 * takes its place. Returns null for an edit that still leaves text with no
 * place in a patch, which is not made at all.
 */
export function guardEdit(source: string, edit: TextEdit): Guarded | null {
    const { from, text, to } = edit;
    const isTyped = from === to && text.length === 1;
    const inside = isTyped ? markAround(source, from) : null;
    const step = isTyped ? stepOver(source, from, text) : null;
    if (step !== null || (inside && source[from] === text)) {
        return { caret: step ?? from + 1, text: source };
    }
    const put = (added: string, after = '', start = from, end = to) => ({
        caret: start + added.length,
        text: source.slice(0, start) + added + after + source.slice(end),
    });
    const kept = keptMarks(source, edit);
    const closing = closingFor(text);
    const attempts = [put(text), put(text, kept)];
    const hole = /^ ?_(?![\p{ID_Continue}$])/u.exec(source.slice(from));
    if (isTyped && hole && !/[\s,)\]}]/.test(text)) {
        const lead = hole[0].length - 1;
        const added = source.slice(from, from + lead) + text;
        const end = from + hole[0].length;
        attempts.unshift(put(added, '', from, end));
        attempts.push(put(added, closing, from, end));
    }
    attempts.push(put(text, closing), put(text, closing + kept));
    if (isTyped) {
        // Parameters are only that with what follows their bracket.
        const close = closeAround(source, from);
        if (close !== null && (text === ',' || text === '=')) {
            const rest = source.slice(to, close + 1);
            for (const mark of [' =', ' =>']) {
                attempts.push(put(text, rest + mark, from, close + 1));
            }
        }
        if (text === '/') {
            // A comment takes the rest of its line, so that moves down.
            attempts.push(put(text, '\n'), put(text, '/\n'));
        }
        const long = LONG_MARKS.filter((mark) => mark.startsWith(text));
        attempts.push(...long.map((mark) => put(text, mark.slice(1))));
        if (inside && /\d/.test(text) && source[inside.start] === '.') {
            // The first dot was that of a number.
            attempts.unshift(put(`.${text}`, '', inside.start, inside.end));
        }
        if (inside) {
            attempts.push(put(text, '', inside.end, inside.end));
        }
    } else if (text === '') {
        const cut = markAround(source, from) ?? markAround(source, to);
        if (cut) {
            const start = Math.min(cut.start, from);
            attempts.push(put('', '', start, Math.max(cut.end, to)));
        }
    }
    return attempts.find((attempt) => isWhole(attempt.text)) ?? null;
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

/** The longer mark that `at` is in the middle of. */
function markAround(
    source: string,
    at: number,
): { start: number; end: number } | null {
    for (const mark of LONG_MARKS) {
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
    if (key === ' ' && /^ =/.test(rest)) {
        return at + 1;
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
