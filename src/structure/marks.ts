import { HOLE_AHEAD } from './holes';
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

/** `source` with `added` in place of part of it, and `after` past the caret. */
export const put = (
    source: string,
    { from, text, to }: TextEdit,
    after = '',
): Guarded => ({
    caret: from + text.length,
    text: source.slice(0, from) + text + after + source.slice(to),
});

/** Whether every bracket, text and comment in `source` is closed. */
export function isClosed(source: string): boolean {
    const tokens = tokenize(source);
    const pairs = bracketPairs(tokens);
    return tokens.every(
        ({ closed, kind, text }, i) =>
            closed && (kind !== 'punct' || !isBracket(text) || pairs.has(i)),
    );
}

const isBracket = (text: string) => /^[()[\]{}]$/.test(text);

/** Whether `at` is in code, rather than in text or a comment. */
export function isCode(source: string, at: number): boolean {
    return !tokenize(source).some(
        ({ end, kind, start }) =>
            (kind === 'str' && start < at && at < end) ||
            (kind === 'comment' && start < at && at <= end),
    );
}

/** The closing marks that `text` opens and does not close, innermost first. */
export function closingFor(text: string): string {
    if (/^['"`]$/.test(text)) {
        return text;
    }
    const tokens = tokenize(text);
    const pairs = bracketPairs(tokens);
    return tokens
        .filter(
            ({ kind, text: mark }, i) =>
                kind === 'punct' && '([{'.includes(mark) && !pairs.has(i),
        )
        .toReversed()
        .map(({ text: mark }) => PARTNERS[mark])
        .join('');
}

/** The marks an edit deletes whose partners it leaves behind. */
export function keptMarks(source: string, { from, to }: TextEdit): string {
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

/** What deleting one of two brackets or quotes with nothing in them leaves. */
export function withoutEmptyPair(source: string, at: number): Guarded | null {
    const tokens = tokenize(source);
    const i = tokens.findIndex(({ end, start }) => start <= at && at < end);
    const partner = bracketPairs(tokens).get(i) ?? i;
    const kind = tokens[i]?.kind;
    if (kind !== 'str' && partner === i) {
        return null;
    }
    const from = tokens[Math.min(i, partner)].start;
    const to = tokens[Math.max(i, partner)].end;
    const inside = source.slice(from + 1, to - 1);
    const isEmpty = kind === 'str' ? inside === '' : /^\s*_?\s*$/.test(inside);
    return isEmpty && to - from > 1
        ? put(source, { from, text: '', to })
        : null;
}

/**
 * Where the caret goes when typing `key` only passes what is there already:
 * the end of brackets or text, or what follows parameters.
 */
export function stepOver(
    source: string,
    at: number,
    key: string,
): number | null {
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
    const hole = HOLE_AHEAD.exec(rest);
    if (/^[)\]}]$/.test(key) && hole) {
        return stepOver(source, at + hole[0].length, key);
    }
    const space = rest.search(/\S/);
    const end = at + space;
    if (space < 0 || source[end] !== key) {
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

/** Typing `mark` before code puts that code in it, as much as could be. */
export function waysToWrap(source: string, at: number, mark: string) {
    const close = PARTNERS[mark];
    if (!close || !/[^\s,;.)\]}]/.test(source[at] ?? ' ')) {
        return [];
    }
    const rest = source.slice(at);
    const tokens = tokenize(rest);
    const pairs = bracketPairs(tokens);
    const ends: number[] = [];
    for (let i = 0; tokens[i].kind !== 'end'; i += 1) {
        const { kind, text } = tokens[i];
        const isPast = /^[)\]};]$/.test(text) || (text === ',' && mark !== '{');
        if (isPast || kind === 'comment') {
            break;
        }
        i = pairs.get(i) ?? i;
        ends.push(tokens[i].end);
    }
    const isText = close === mark;
    return ends
        .filter((end) => !isText || !/[\n\r'"`]/.test(rest.slice(0, end)))
        .toReversed()
        .map((end) =>
            put(
                source,
                { from: at, text: mark, to: at + end },
                rest.slice(0, end) + close,
            ),
        );
}

/** Typing a closing mark inside a pair of its kind closes the pair there. */
export function closeHere(
    source: string,
    at: number,
    mark: string,
): Guarded | null {
    const tokens = tokenize(source);
    const pairs = bracketPairs(tokens);
    const around = tokens.findLast(({ end, kind, start }, i) =>
        kind === 'str'
            ? source[start] === mark && start < at && at < end
            : end <= at &&
              PARTNERS[source[start]] === mark &&
              at < (tokens[pairs.get(i) ?? i]?.start ?? 0),
    );
    if (!around) {
        return null;
    }
    const last =
        around.kind === 'str'
            ? around.end - 1
            : tokens[pairs.get(tokens.indexOf(around))!].start;
    return put(
        source,
        { from: at, text: mark, to: last + 1 },
        source.slice(at, last),
    );
}
