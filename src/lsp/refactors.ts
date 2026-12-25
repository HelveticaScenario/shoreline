import {
    CodeActionTriggerKind,
    type CodeAction,
    type CodeActionParams,
} from 'vscode-languageserver-protocol';
import { nameAt } from '@shoreline/lang';
import type { OpenDocumentState } from './documentStore';
import { computeExtractRefactors, type ExtractKind } from './extractRefactors';
import { computeInlineVariableRefactor } from './inlineVariable';
import { offsetRangeFromLspRange } from './lspHelpers';
import type { RequestContext } from './serverServices';

const EXTRACT_KINDS: readonly ExtractKind[] = [
    'refactor.extract.constant',
    'refactor.extract.function',
];
const INLINE_KIND = 'refactor.inline.variable';

export const REFACTOR_KINDS = [...EXTRACT_KINDS, INLINE_KIND];

/** Whether an action of kind `kind` was asked for. */
export function isWantedKind(
    kind: string,
    only: readonly string[] | undefined,
): boolean {
    return (
        !only ||
        only.some(
            (asked) =>
                asked === '' || kind === asked || kind.startsWith(`${asked}.`),
        )
    );
}

/** The extract and inline refactors at a selection. */
export async function computeRefactors(
    ctx: RequestContext,
    doc: OpenDocumentState,
    { context, range }: CodeActionParams,
): Promise<CodeAction[]> {
    const selection = offsetRangeFromLspRange(doc.lines, range);
    const isCursor = selection.start === selection.end;
    const isAutomatic = context.triggerKind === CodeActionTriggerKind.Automatic;
    const kinds = EXTRACT_KINDS.filter((kind) =>
        isWantedKind(kind, context.only),
    );
    const { program } = doc.parsed;
    const name = isWantedKind(INLINE_KIND, context.only)
        ? (nameAt(program, selection.start) ??
          nameAt(program, selection.start - 1))
        : null;
    const declares = name && doc.scopes.resolve(name)?.node === name;
    const [extracts, inline] = await Promise.all([
        isAutomatic && isCursor
            ? []
            : computeExtractRefactors(ctx, doc, selection, new Set(kinds)),
        name && (declares || !isAutomatic)
            ? computeInlineVariableRefactor(ctx, doc, name)
            : null,
    ]);
    return inline ? [...extracts, inline] : extracts;
}
