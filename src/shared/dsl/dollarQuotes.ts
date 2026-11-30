/**
 * `$'c e g'` and `$"c e g"` read like a mini-notation pattern but are not
 * JavaScript: `$` takes a template literal (`` $`c e g` ``) or a call
 * (`$('c e g')`). The parser's own errors there (`';' expected.`) don't say
 * so, so the editor shows one diagnostic saying to use backticks instead.
 */
import type * as TS from 'typescript';

/** The diagnostic's code; outside TypeScript's own range. */
export const DOLLAR_QUOTE_CODE = 90001;

export interface DollarQuote {
    /** Offset of the `$`. */
    start: number;
    /** Offset just past the closing quote. */
    end: number;
    /** The string's text between its quotes, as written. */
    body: string;
}

/** Every `$` written directly before a closed quoted string in `sourceFile`. */
export function findDollarQuotes(
    ts: typeof TS,
    sourceFile: TS.SourceFile,
): DollarQuote[] {
    const text = sourceFile.text;
    if (!text.includes("$'") && !text.includes('$"')) {
        return [];
    }
    const dollarEnds = new Map<number, number>();
    const strings: TS.StringLiteral[] = [];
    const visit = (node: TS.Node): void => {
        if (ts.isIdentifier(node) && node.text === '$') {
            dollarEnds.set(node.end, node.getStart(sourceFile));
        } else if (ts.isStringLiteral(node) && !node.isUnterminated) {
            strings.push(node);
        }
        ts.forEachChild(node, visit);
    };
    visit(sourceFile);
    const found: DollarQuote[] = [];
    for (const literal of strings) {
        const literalStart = literal.getStart(sourceFile);
        const start = dollarEnds.get(literalStart);
        if (start === undefined) {
            continue;
        }
        found.push({
            start,
            end: literal.end,
            body: text.slice(literalStart + 1, literal.end - 1),
        });
    }
    return found;
}

/** `body`, a quoted string's text as written, as the text of a template literal. */
export function templateBody(body: string): string {
    return body.replace(/\\[\s\S]|`|\$\{/g, (match) => {
        if (match === "\\'" || match === '\\"') {
            return match[1];
        }
        return match === '`' || match === '${' ? `\\${match}` : match;
    });
}

/** `written` as a pattern in backticks, or null when it is not a `$'…'`. */
export function backtickedPattern(written: string): string | null {
    const quoted = /^\$(['"])([\s\S]*)\1$/.exec(written);
    return quoted ? `$\`${templateBody(quoted[2])}\`` : null;
}

/** What the diagnostic on `quote`, in `text`, says. */
export function dollarQuoteMessage(quote: DollarQuote, text: string): string {
    return `Patterns use backticks: write $\`${templateBody(quote.body)}\`, or call $(${text.slice(quote.start + 1, quote.end)}).`;
}
