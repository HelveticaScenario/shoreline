export type TokenKind =
    'name' | 'num' | 'str' | 'punct' | 'comment' | 'junk' | 'end';

export interface Token {
    readonly kind: TokenKind;
    readonly text: string;
    readonly start: number;
    readonly end: number;
    /** Line breaks between this token and the one before it. */
    readonly breaks: number;
    /** False for text the patch ends or breaks off inside. */
    readonly closed: boolean;
}

const COMMENT = /\/\/[^\n\r]*|\/\*(?:(?!\*\/)[\s\S])*(?:\*\/)?/y;
const SPACE = /\s+/y;
const NAME = /[\p{ID_Start}$_][\p{ID_Continue}$]*/uy;
const NUMBER = /0x[\da-f]+|(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?/iy;
const PUNCT =
    /\.\.\.|=>|:=|===|!==|==|!=|<=|>=|&&|\|\||\?\?|\*\*|[-+*/%<>!=?:;,.()[\]{}]/y;

/** Where the text that starts with a quote at `start` ends. */
function quotedEnd(
    source: string,
    start: number,
): { closed: boolean; end: number } {
    const quote = source[start];
    let i = start + 1;
    while (i < source.length) {
        const char = source[i];
        const next = source[i + 1] ?? '\n';
        if (char === '\\' && (quote === '`' || !/[\n\r]/.test(next))) {
            i += 2;
        } else if (char === quote) {
            return { closed: true, end: i + 1 };
        } else if (quote !== '`' && /[\n\r]/.test(char)) {
            return { closed: false, end: i };
        } else if (quote === '`' && source.startsWith('${', i)) {
            i = insertionEnd(source, i + 2);
        } else {
            i += 1;
        }
    }
    const line = source.slice(start).search(/[\n\r]/);
    return { closed: false, end: line < 0 ? source.length : start + line };
}

/** Just past the `}` that ends the insertion whose code starts at `start`. */
export function insertionEnd(source: string, start: number): number {
    let depth = 1;
    let i = start;
    while (i < source.length) {
        const char = source[i];
        if ('\'"`'.includes(char)) {
            i = quotedEnd(source, i).end;
            continue;
        }
        const comment = match(COMMENT, source, i);
        if (comment) {
            i += comment.length;
            continue;
        }
        depth += char === '{' ? 1 : char === '}' ? -1 : 0;
        i += 1;
        if (depth === 0) {
            return i;
        }
    }
    return i;
}

function match(pattern: RegExp, source: string, at: number): string | null {
    pattern.lastIndex = at;
    return pattern.exec(source)?.[0] ?? null;
}

/** Splits any text into tokens. Every character that is not space is in one. */
export function tokenize(source: string): Token[] {
    const tokens: Token[] = [];
    let at = 0;
    let breaks = 0;
    const push = (kind: TokenKind, end: number, closed = true) => {
        const text = source.slice(at, end);
        tokens.push({ breaks, closed, end, kind, start: at, text });
        breaks = 0;
        at = end;
    };
    while (at < source.length) {
        const space = match(SPACE, source, at);
        if (space) {
            breaks += space.split(/\r\n|\n|\r/).length - 1;
            at += space.length;
            continue;
        }
        if (source.startsWith('//', at)) {
            const length = source.slice(at).search(/[\n\r]/);
            push('comment', length < 0 ? source.length : at + length);
        } else if (source.startsWith('/*', at)) {
            const close = source.indexOf('*/', at + 2);
            push('comment', close < 0 ? source.length : close + 2, close >= 0);
        } else if ('\'"`'.includes(source[at])) {
            const { closed, end } = quotedEnd(source, at);
            push('str', end, closed);
        } else {
            const found = (
                [
                    ['name', NAME],
                    ['num', NUMBER],
                    ['punct', PUNCT],
                ] as const
            ).find(([, pattern]) => match(pattern, source, at));
            const [kind, pattern] = found ?? (['junk', /[\s\S]/uy] as const);
            push(kind, at + match(pattern, source, at)!.length);
        }
    }
    push('end', source.length);
    return tokens;
}

const CLOSER: Readonly<Record<string, string>> = {
    '(': ')',
    '[': ']',
    '{': '}',
};

/** The index of each bracket's partner, for every bracket that has one. */
export function bracketPairs(tokens: readonly Token[]): Map<number, number> {
    const pairs = new Map<number, number>();
    const open: number[] = [];
    tokens.forEach(({ kind, text }, i) => {
        if (kind !== 'punct') {
            return;
        }
        if (text in CLOSER) {
            open.push(i);
            return;
        }
        if (!')]}'.includes(text)) {
            return;
        }
        const from = open.findLastIndex((o) => CLOSER[tokens[o].text] === text);
        if (from >= 0) {
            pairs.set(open[from], i);
            pairs.set(i, open[from]);
            open.length = from;
        }
    });
    return pairs;
}
