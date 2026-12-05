import {
    CodeActionKind,
    type CodeAction,
    type CodeActionParams,
    type ServerCapabilities,
} from 'vscode-languageserver-protocol';
import { quickFixes } from './quickFixes';
import { REFACTOR_KINDS, computeRefactors, isWantedKind } from './refactors';
import { isNotReady } from './responseError';
import type { RequestContext } from './serverServices';

export const CODE_ACTION_CAPABILITIES: ServerCapabilities = {
    codeActionProvider: {
        codeActionKinds: [CodeActionKind.QuickFix, ...REFACTOR_KINDS],
    },
};

/**
 * The code actions at a range, of the kinds asked for. Those that need the type
 * checker are left out while it is not ready, if there are others.
 */
export async function handleCodeAction(
    ctx: RequestContext,
    params: CodeActionParams,
): Promise<CodeAction[]> {
    const doc = ctx.services.docs.get(params.textDocument.uri);
    if (!doc) {
        return [];
    }
    const { only } = params.context;
    const wants = (kind: string) =>
        isWantedKind(kind, only) ||
        !!only?.some((asked) => asked.startsWith(`${kind}.`));
    const answers = await Promise.allSettled([
        ...(wants(CodeActionKind.QuickFix) ? quickFixes(ctx, doc, params) : []),
        REFACTOR_KINDS.some(wants) && !doc.parsed.recovered
            ? computeRefactors(ctx, doc, params)
            : [],
    ]);

    const actions: CodeAction[] = [];
    let notReady: unknown;
    for (const answer of answers) {
        if (answer.status === 'fulfilled') {
            actions.push(...answer.value);
        } else if (isNotReady(answer.reason)) {
            notReady = answer.reason;
        } else {
            throw answer.reason;
        }
    }
    const wanted = actions.filter(({ kind }) => isWantedKind(kind ?? '', only));
    if (wanted.length === 0 && notReady) {
        throw notReady;
    }
    return wanted;
}
