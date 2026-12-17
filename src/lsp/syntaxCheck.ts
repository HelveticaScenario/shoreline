import {
    applyEdit,
    firstNewError,
    growth,
    parseShoreline,
    type PatchDialect,
    type ShorelineDiagnostic,
    type SourceEdit,
} from '@shoreline/lang';

/**
 * Whether `edit` adds a syntax error to `text`, which has `known`. Errors the
 * text has elsewhere, moved by the edit, do not count.
 */
export function addsSyntaxError(
    text: string,
    known: readonly ShorelineDiagnostic[],
    edit: SourceEdit,
    dialect?: PatchDialect,
): boolean {
    const key = (end: number, { code }: ShorelineDiagnostic) =>
        `${end}:${code}`;
    const before = known.flatMap((error) =>
        error.end <= edit.start
            ? [key(error.end, error)]
            : error.end >= edit.end
              ? [key(error.end + growth(edit), error)]
              : [],
    );
    const { diagnostics } = parseShoreline(applyEdit(text, edit), { dialect });
    return (
        firstNewError(before, diagnostics, (error) => key(error.end, error)) !==
        undefined
    );
}
