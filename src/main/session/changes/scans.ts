/**
 * Which of a text is code, and which brackets, strings, patterns and comments are
 * open in it. As proved in `proof/scans.dfy`: change the two together.
 */

type Mode =
    | 'code'
    /** After a slash, which can start a comment. */
    | 'slash'
    | 'line'
    | 'block'
    /** After a star in a block comment. */
    | 'star'
    | 'quote'
    | 'escape'
    /** After a dollar in a template. */
    | 'dollar'
    | 'pattern'
    /** In square brackets in a pattern, where a slash does not end it. */
    | 'set'
    | 'patternEscape'
    | 'setEscape';

/** What a text starts with, as far as it is read. */
type Head = 'nothing' | 'name' | 'named' | 'option' | 'other';

/** How a text ends. */
interface Scan {
    readonly mode: Mode;
    /** The quote that it is in. */
    readonly quote: string;
    /** The brackets that it leaves open, where `$` opens a hole in a template. */
    readonly open: string;
    readonly isBad: boolean;
    readonly head: Head;
    /** The commas before its first code, outside of any brackets. */
    readonly lead: number;
    /** Those after its last. */
    readonly trail: number;
    /** Its last code or comma, and its last code. */
    readonly last: string;
    readonly end: string;
    /** The word, or the signs in a row, that it ends with, and a space if one follows. */
    readonly word: string;
}

const CLEAN: Scan = {
    end: ' ',
    head: 'nothing',
    isBad: false,
    last: ' ',
    lead: 0,
    mode: 'code',
    open: '',
    quote: ' ',
    trail: 0,
    word: '',
};

const endsLine = (c: string) => '\r\n\u2028\u2029'.includes(c);
const isSpace = (c: string) => ' \t\r\n'.includes(c);
/** Space that is none to `isSpace`, as code pasted from elsewhere can have. */
const isOddSpace = (c: string) =>
    '\u00A0\u1680\u2028\u2029\u202F\u205F\u3000\uFEFF'.includes(c) ||
    ('\u2000' <= c && c <= '\u200A');
const isDigit = (c: string) => '0' <= c && c <= '9';
const isName = (c: string) =>
    /^[\w$]$/.test(c) || (c > '\u007F' && !isOddSpace(c));
const isQuote = (c: string) => `'"\``.includes(c);

/** Whether code can end in it. */
const isEnd = (c: string) => isName(c) || isQuote(c) || ')]}'.includes(c);

/** The words that a value comes after. */
const BEFORE_VALUE = [
    'await',
    'case',
    'delete',
    'do',
    'else',
    'in',
    'instanceof',
    'new',
    'of',
    'return',
    'throw',
    'typeof',
    'void',
    'yield',
];

/** Whether a slash after it divides. After anything else, one starts a pattern. */
const canDivide = ({ last, word }: Scan) =>
    isEnd(last)
        ? !BEFORE_VALUE.includes(word.trimEnd())
        : ['++', '--'].includes(word.trimEnd());

/** `word` with `c` after it. */
const wordWith = (word: string, c: string) =>
    (isName(c) && word !== '' && isName(word.at(-1)!)) ||
    ('+-'.includes(c) && word === c)
        ? word + c
        : isName(c) || '+-'.includes(c)
          ? c
          : '';

const closes = (open: string) =>
    open === '(' ? ')' : open === '[' ? ']' : '}';

function headWith(head: Head, c: string): Head {
    switch (head) {
        case 'nothing':
            return isName(c)
                ? 'name'
                : c === "'" || c === '"'
                  ? 'named'
                  : 'other';
        case 'name':
            return isName(c) ? 'name' : c === ':' ? 'option' : 'other';
        case 'named':
            return c === ':' ? 'option' : 'other';
        default:
            return head;
    }
}

function coded(s: Scan, c: string): Scan {
    // The point in `5.` ends a number.
    const end = c === '.' && isDigit(s.last) ? s.last : c;
    return {
        ...s,
        end,
        head: s.open === '' ? headWith(s.head, c) : s.head,
        last: end,
        mode: 'code',
        trail: 0,
        word: wordWith(s.word, c),
    };
}

function inCode(s: Scan, c: string): Scan {
    if (c === '/') {
        return { ...s, mode: 'slash' };
    }
    if (isQuote(c)) {
        return { ...coded(s, c), mode: 'quote', quote: c };
    }
    if (c === ',' && s.open === '') {
        const next: Scan = { ...s, last: c, mode: 'code', word: '' };
        return s.head === 'nothing'
            ? { ...next, lead: s.lead + 1 }
            : {
                  ...next,
                  head: s.head === 'option' ? 'option' : 'other',
                  trail: s.trail + 1,
              };
    }
    if (isSpace(c)) {
        const isNamed = s.open === '' && s.head === 'name';
        return {
            ...s,
            head: isNamed ? 'named' : s.head,
            mode: 'code',
            word: s.word.trimEnd() + (s.word === '' ? '' : ' '),
        };
    }
    if ('([{'.includes(c)) {
        return { ...coded(s, c), open: s.open + c };
    }
    if (')]}'.includes(c)) {
        const open = s.open.slice(-1);
        if (open === '' || closes(open) !== c) {
            return { ...s, isBad: true };
        }
        const next: Scan = { ...coded(s, c), open: s.open.slice(0, -1) };
        return open === '$' ? { ...next, mode: 'quote', quote: '`' } : next;
    }
    return coded(s, c);
}

function inQuote(s: Scan, quote: string, c: string): Scan {
    if (c === '\\') {
        return { ...s, mode: 'escape', quote };
    }
    if (c === quote) {
        return { ...s, mode: 'code', quote };
    }
    if (quote === '`' && c === '$') {
        return { ...s, mode: 'dollar', quote };
    }
    return quote !== '`' && endsLine(c)
        ? { ...s, isBad: true }
        : { ...s, mode: 'quote', quote };
}

function inPattern(s: Scan, c: string, mode: 'pattern' | 'set'): Scan {
    if (endsLine(c)) {
        return { ...s, isBad: true };
    }
    if (c === '\\') {
        return { ...s, mode: mode === 'set' ? 'setEscape' : 'patternEscape' };
    }
    if (c === '/' && mode === 'pattern') {
        // Code can end in a pattern, as it can in brackets.
        return { ...s, end: ')', last: ')', mode: 'code' };
    }
    return {
        ...s,
        mode:
            c === '['
                ? 'set'
                : c === ']' || mode === 'pattern'
                  ? 'pattern'
                  : mode,
    };
}

function step(s: Scan, c: string): Scan {
    switch (s.mode) {
        case 'code':
            return inCode(s, c);
        case 'slash':
            return c === '/'
                ? { ...s, mode: 'line' }
                : c === '*'
                  ? { ...s, mode: 'block' }
                  : canDivide(s)
                    ? inCode(coded(s, '/'), c)
                    : inPattern(coded(s, '/'), c, 'pattern');
        case 'line':
            return endsLine(c) ? { ...s, mode: 'code' } : s;
        case 'block':
            return c === '*' ? { ...s, mode: 'star' } : s;
        case 'star':
            return c === '/'
                ? { ...s, mode: 'code' }
                : { ...s, mode: c === '*' ? 'star' : 'block' };
        case 'quote':
            return inQuote(s, s.quote, c);
        case 'escape':
            return { ...s, mode: 'quote' };
        case 'dollar':
            return c === '{'
                ? {
                      ...s,
                      last: '{',
                      mode: 'code',
                      open: `${s.open}$`,
                      word: '',
                  }
                : inQuote(s, '`', c);
        case 'pattern':
        case 'set':
            return inPattern(s, c, s.mode);
        case 'patternEscape':
        case 'setEscape':
            return endsLine(c)
                ? { ...s, isBad: true }
                : {
                      ...s,
                      mode: s.mode === 'setEscape' ? 'set' : 'pattern',
                  };
    }
}

export function scan(text: string): Scan {
    let s = CLEAN;
    for (let i = 0; i < text.length && !s.isBad; i++) {
        s = step(s, text[i]);
    }
    return s;
}

/** A text without the commas and the space right in braces, as between options. */
export function lettersOf(text: string): string {
    let [letters, s] = ['', CLEAN];
    for (const c of text.split('')) {
        const isInBraces = s.mode === 'code' && s.open.endsWith('{');
        if (s.isBad || !isInBraces || !(isSpace(c) || c === ',')) {
            letters += c;
        }
        s = s.isBad ? s : step(s, c);
    }
    return letters;
}

/** Whether a text closes all that it opens, and nothing else. */
export const isWhole = (text: string): boolean => {
    const { isBad, mode, open } = scan(text);
    return !isBad && mode === 'code' && open === '';
};

/** Whether a text is whole, and is options or no code. */
export const areOptions = (text: string): boolean => {
    const { end, head } = scan(text);
    return (
        isWhole(text) &&
        (head === 'nothing' || (head === 'option' && isEnd(end)))
    );
};

/** Whether there is a comma between the code of any two texts. */
export function areApart(texts: readonly string[]): boolean {
    let needs = false;
    for (const { head, lead, trail } of texts.map(scan)) {
        if (head === 'nothing') {
            needs &&= lead === 0;
        } else if (needs && lead === 0) {
            return false;
        } else {
            needs = trail === 0;
        }
    }
    return true;
}

/**
 * Whether there is just one comma between the code of any two texts, and none
 * before the first or beside the one that `rest` starts with.
 */
export function areEven(texts: readonly string[], rest: string): boolean {
    let room = 0;
    for (const { head, lead, trail } of texts.map(scan)) {
        if (head === 'nothing' ? lead > room : lead !== room || trail > 1) {
            return false;
        }
        room = head === 'nothing' ? room - lead : 1 - trail;
    }
    return !/^[ \t\r\n]*,/.test(rest) || room === 1;
}

/** Whether a text closes what it does not open, or has a string without its end. */
export const isBroken = (text: string): boolean => scan(text).isBad;

/** Whether code can come after `text` as the first in brackets, or after a comma. */
export const isBefore = (text: string): boolean => {
    const { isBad, last, mode } = scan(text);
    return !isBad && mode === 'code' && ',([{'.includes(last);
};

/** Whether `text` starts with a comma, or closes the brackets that it is in. */
export const isAfter = (text: string): boolean =>
    /^[ \t\r\n]*[,)\]}]/.test(text);
