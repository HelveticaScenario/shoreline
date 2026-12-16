import {
    CodeActionTriggerKind,
    type CodeAction,
    type CodeActionParams,
} from 'vscode-languageserver-protocol';
import {
    isValueBindingReference,
    isValueBindingStatement,
    nameAt,
    nodesAt,
    type Identifier,
    type Program,
    type ValueBindingReference,
    type ValueBindingStatement,
} from '@shoreline/lang';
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

/** The identifier, `~name` reference, or `~name:` label at `offset`. */
function inlineNodeAt(
    program: Program,
    offset: number,
): Identifier | ValueBindingReference | ValueBindingStatement | null {
    const ident = nameAt(program, offset);
    if (ident) {
        return ident;
    }
    const found = nodesAt(program, offset).at(-1);
    if (isValueBindingReference(found)) {
        return found;
    }
    if (
        isValueBindingStatement(found) &&
        found.label.start <= offset &&
        offset < found.label.end
    ) {
        return found;
    }
    return null;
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
        ? (inlineNodeAt(program, selection.start) ??
          inlineNodeAt(program, selection.start - 1))
        : null;
    const declares =
        name !== null &&
        (isValueBindingStatement(name) ||
            doc.scopes.resolve(name)?.node === name);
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
