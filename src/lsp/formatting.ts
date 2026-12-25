import type { Options } from 'prettier';
import * as prettier from 'prettier/standalone';
import {
    LSPErrorCodes,
    ResponseError,
    type DocumentFormattingParams,
    type TextEdit,
} from 'vscode-languageserver-protocol';
import {
    applyEdit,
    applyEdits,
    columns,
    editWithin,
    tokenEdits,
    parseShoreline,
    type SourceEdit,
    type SourceSpan,
    formatUnits,
    indentLines,
    type FormatUnit,
} from '@shoreline/lang';
import {
    SHORELINE_PARSER,
    SHORELINE_PRETTIER_PLUGINS,
    sameProgram,
} from '@shoreline/prettier-plugin';
import type { ResolvedPrettierOptions } from '../shared/dsl/prettierOptions';
import type { OpenDocumentState } from './documentStore';
import { lspEdit } from './lspHelpers';
import type { FormatStatementParams, FormatStatementResult } from './protocol';
import type { RequestContext } from './serverServices';

const TOO_DEEP = 'This patch is nested too deeply to format';

const MIN_PRINT_WIDTH = 20;

/**
 * Prettier lays some method chains out anew once an object in them has been
 * broken over lines, so its first output is not always its last.
 */
const MAX_PASSES = 4;

/** The line break every line of `text` ends with; `\n` when they differ. */
function lineBreakOf(text: string): 'crlf' | 'lf' {
    return /\r\n/.test(text) && !/(?<!\r)\n|\r(?!\n)/.test(text)
        ? 'crlf'
        : 'lf';
}

/**
 * `text` as Format Document prints it, with a final line break if it has one.
 * Formatting the result again leaves it as it is. Throws when `text` does not
 * parse. Output that is not the same program with the same comments is
 * dropped, and `text` comes back as it is.
 */
export async function formatShorelineText(
    text: string,
    settings: ResolvedPrettierOptions,
): Promise<string> {
    const options: Options = {
        endOfLine: lineBreakOf(text),
        ...settings,
        parser: SHORELINE_PARSER,
        plugins: SHORELINE_PRETTIER_PLUGINS,
    };
    let printed = await prettier.format(text, options);
    for (let pass = 1; pass < MAX_PASSES; pass++) {
        if (parseShoreline(printed).recovered) {
            return text;
        }
        const again = await prettier.format(printed, options);
        if (again === printed) {
            break;
        }
        printed = again;
    }
    const formatted = /[\r\n]$/.test(text) ? printed : printed.trimEnd();
    return sameProgram(parseShoreline(text), parseShoreline(formatted))
        ? formatted
        : text;
}

async function formatUnit(
    { code, indent }: FormatUnit,
    settings: ResolvedPrettierOptions,
): Promise<string> {
    const { printWidth, tabWidth } = settings;
    const indentWidth = columns(indent, tabWidth);
    const formatted = await formatShorelineText(code, {
        ...settings,
        printWidth: Math.max(printWidth - indentWidth, MIN_PRINT_WIDTH),
    });
    return indentLines(formatted, indent);
}

/**
 * What `format` gives, or null for code nested deeper than the call stack, as
 * a chain of a thousand calls is for Prettier.
 */
async function unlessTooDeep<T>(format: () => Promise<T>): Promise<T | null> {
    try {
        return await format();
    } catch (err) {
        if (err instanceof RangeError) {
            return null;
        }
        throw err;
    }
}

async function formatStatementsAt(
    text: string,
    spans: readonly SourceSpan[],
    settings: ResolvedPrettierOptions,
): Promise<string> {
    const parsed = parseShoreline(text);
    const edits: SourceEdit[] = [];
    for (const unit of formatUnits(parsed, spans)) {
        const { end, start } = unit;
        edits.push({
            end,
            start,
            text: await formatUnit(unit, settings),
        });
    }
    const isSame = (edited: string) =>
        sameProgram(parsed, parseShoreline(edited, { cache: false }));
    const all = applyEdits(text, edits).text;
    if (isSame(all)) {
        return all;
    }
    let out = text;
    for (const edit of edits.reverse()) {
        const next = applyEdit(out, edit);
        if (isSame(next)) {
            out = next;
        }
    }
    return out;
}

/**
 * `text` with the smallest statement around each of `spans` formatted at its
 * own indent. A statement that does not parse, shares its lines with other
 * code or cannot be formatted alone stays as it is, and so does all of a patch
 * that is nested too deeply.
 */
export async function formatChangedStatements(
    text: string,
    spans: readonly SourceSpan[],
    settings: ResolvedPrettierOptions,
): Promise<string> {
    const formatted = await unlessTooDeep(() =>
        formatStatementsAt(text, spans, settings),
    );
    return formatted ?? text;
}

/** The edits that turn `part` of `doc` into `newText`. */
export function minimalTextEdits(
    { lines, text }: Pick<OpenDocumentState, 'lines' | 'text'>,
    newText: string,
    part: SourceSpan = { end: text.length, start: 0 },
): TextEdit[] {
    const { end, start } = part;
    return tokenEdits(text.slice(start, end), newText).map((edit) =>
        lspEdit(lines, editWithin(edit, -start)),
    );
}

export async function handleFormatting(
    { services }: RequestContext,
    params: DocumentFormattingParams,
): Promise<TextEdit[]> {
    const doc = services.docs.get(params.textDocument.uri);
    if (!doc || doc.parsed.recovered) {
        return [];
    }
    const formatted = await unlessTooDeep(() =>
        formatShorelineText(doc.text, services.getSettings()),
    );
    if (formatted === null) {
        throw new ResponseError(LSPErrorCodes.RequestFailed, TOO_DEEP);
    }
    return minimalTextEdits(doc, formatted);
}

/** The edits that format the statement at a position; null leaves it as it is. */
export async function handleFormatStatement(
    { services }: RequestContext,
    { position, textDocument }: FormatStatementParams,
): Promise<FormatStatementResult | null> {
    const doc = services.docs.get(textDocument.uri);
    if (!doc || doc.version !== textDocument.version) {
        return null;
    }
    const offset = doc.lines.offsetAt(position.line, position.character);
    const formatted = await formatChangedStatements(
        doc.text,
        [{ end: offset, start: offset }],
        services.getSettings(),
    );
    return {
        edits: minimalTextEdits(doc, formatted),
        version: doc.version,
    };
}
