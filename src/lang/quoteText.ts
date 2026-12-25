import { isIdentifierText } from 'typescript-7/ast/scanner';

/** `value` as the source writes it, in `digits` significant digits. */
export function numberText(value: number, digits = 6): string {
    return String(Number(value.toPrecision(digits)));
}

/** `text` as a JS string literal in `quote`. */
export function quoteText(text: string, quote: string): string {
    const body = text
        .replace(/\\/g, '\\\\')
        .replace(/\n/g, '\\n')
        .replace(/\r/g, '\\r')
        .replaceAll(quote, `\\${quote}`);
    return `${quote}${quote === '`' ? body.replaceAll('${', '\\${') : body}${quote}`;
}

/**
 * `text` as a JS string literal, in the first of `preferred`, the other plain
 * quote and a backtick that it does not hold (`${` counts as holding a
 * backtick). One that holds all three is quoted in `preferred`.
 */
export function quoteFreely(text: string, preferred: string): string {
    const holds = (q: string) =>
        text.includes(q) || (q === '`' && text.includes('${'));
    const quote = [preferred, "'", '"', '`'].find((q) => !holds(q));
    return quoteText(text, quote ?? preferred);
}

/** `key` as an object literal writes it, quoted where it must be. */
export function propertyKey(key: string, quote: string): string {
    return isIdentifierText(key)
        ? key
        : quoteText(key, quote === '`' ? "'" : quote);
}
