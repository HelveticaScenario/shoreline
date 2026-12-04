import type { SourceEdit } from '../textEdit';

/** A field's new source literal, given the quote to use for strings. */
export type FieldLiteral = (quote: string) => string;

/** A panel's edit to its call; null when the code already holds the change. */
export type SourceEditResult =
    | { ok: true; edit: SourceEdit | null }
    /**
     * `stale`: the call no longer matches the panel (moved anchor, a shape
     * or count changed by hand). `skipped`: the edited value is not a literal.
     * `unsupported`: the code is not a list the panel can write, or the call
     * does not parse.
     */
    | { ok: false; reason: 'stale' | 'skipped' | 'unsupported' };

/** The result that makes `edit`, or `reason` when the code takes none. */
export function edited(
    edit: SourceEdit | null,
    reason: 'skipped' | 'unsupported' = 'unsupported',
): SourceEditResult {
    return edit ? { edit, ok: true } : { ok: false, reason };
}
