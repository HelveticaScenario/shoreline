const LINE_BREAK = /\r\n|[\n\r\u2028\u2029]/y;
const COMMENT = /\/\/.*|\/\*(?:[^]*?\*\/|.*)/y;
const STRING = /(["'])(?:\\(?:\r\n|[^])|(?!\1)[^\\\n\r])*\1?/y;
const REGEX = /\/(?:\\.|\[(?:\\.|[^\\\]\n\r])*\]|[^\\/[\n\r])+\//y;
const REST_OF_LINE = /.*/y;

/** Code that a value follows, so that a `/` after it starts a regex. */
const VALUE_FOLLOWS =
    /(?:^|[([{,;=:?!&|+\-*%<>~^]|\b(?:await|case|delete|do|else|in|instanceof|new|of|return|throw|typeof|void|yield))$/;
/** Text before a backtick that starts a template. */
const TEMPLATE_START = /[$([,=+:]\s*$/;

/** Templates nested deeper than this are read as if nothing closed them. */
const MAX_TEMPLATE_DEPTH = 100;

function matchEnd(pattern: RegExp, source: string, at: number): number | null {
    pattern.lastIndex = at;
    return pattern.test(source) ? pattern.lastIndex : null;
}

/**
 * Whether the backtick at `end` closes the template from `start`, rather than
 * start another because nothing closes that one.
 */
function closesTemplate(source: string, start: number, end: number): boolean {
    const lines = source.slice(start, end).split(/[\n\r\u2028\u2029]/);
    return lines.length === 1 || !TEMPLATE_START.test(lines.at(-1)!);
}

/** Where the `${` whose code starts at `start` is closed, in `templates`. */
function substitutionEnd(
    source: string,
    start: number,
    templates: number,
): number {
    let depth = 1;
    let at = start;
    while (at < source.length && depth > 0) {
        depth += source[at] === '{' ? 1 : source[at] === '}' ? -1 : 0;
        at = pieceEnd(source, at, templates);
    }
    return at;
}

/**
 * Where the template from `start`, in `templates` others, ends, or null if
 * nothing closes it.
 */
function templateEnd(
    source: string,
    start: number,
    templates: number,
): number | null {
    if (templates >= MAX_TEMPLATE_DEPTH) {
        return null;
    }
    let at = start + 1;
    while (at < source.length) {
        if (source[at] === '`') {
            return closesTemplate(source, start, at) ? at + 1 : null;
        }
        if (source.startsWith('${', at)) {
            at = substitutionEnd(source, at + 2, templates + 1);
        } else {
            at += source[at] === '\\' ? 2 : 1;
        }
    }
    return null;
}

/** Where the comment, string or regex at `at` ends, or null for other code. */
export function textEnd(source: string, at: number): number | null {
    switch (source[at]) {
        case '/':
            return (
                matchEnd(COMMENT, source, at) ??
                (VALUE_FOLLOWS.test(
                    source.slice(Math.max(0, at - 80), at).trimEnd(),
                )
                    ? matchEnd(REGEX, source, at)
                    : null)
            );
        case '"':
        case "'":
            return matchEnd(STRING, source, at);
        default:
            return null;
    }
}

/** Where the text, template or character at `at`, in `templates` templates, ends. */
function pieceEnd(source: string, at: number, templates: number): number {
    return (
        textEnd(source, at) ??
        (source[at] === '`'
            ? (templateEnd(source, at, templates) ??
              matchEnd(REST_OF_LINE, source, at))
            : matchEnd(LINE_BREAK, source, at)) ??
        at + 1
    );
}

/**
 * Where each line after `start` starts, except those in a comment or a
 * template. The text need not be valid: a string ends with its line, and so
 * does a comment or a template that nothing closes.
 */
export function* codeLineStarts(
    source: string,
    start: number,
): Generator<number> {
    let at = start;
    while (at < source.length) {
        const end = pieceEnd(source, at, 0);
        if (matchEnd(LINE_BREAK, source, at) !== null) {
            yield end;
        }
        at = end;
    }
}
