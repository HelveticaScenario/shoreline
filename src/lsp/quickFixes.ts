import type {
    CodeAction,
    CodeActionParams,
    Diagnostic,
} from 'vscode-languageserver-protocol';
import {
    DIAGNOSTIC_CODES,
    backtickedPattern,
    isInvalidPatternQuote,
    isSameSpan,
    migrateSlToSl2,
    needsSl2Migration,
    nodesAt,
} from '@shoreline/lang';
import { REFACTOR_TIMEOUT_MS, type CheckerContext } from './checker';
import { controlQuickFixes } from './controlFixes/controlQuickFixes';
import { diagnosticFix } from './diagnosticFix';
import type { OpenDocumentState } from './documentStore';
import { offsetRangeFromLspRange } from './lspHelpers';
import type { RequestContext } from './serverServices';
import { needsNames, spellingFix } from './spellingFixes';

/** An action that writes the `$'…'` that `diagnostic` is about as `` $`…` ``. */
function patternQuoteFix(
    doc: OpenDocumentState,
    diagnostic: Diagnostic,
): CodeAction | null {
    const span = offsetRangeFromLspRange(doc.lines, diagnostic.range);
    const quoted = nodesAt(doc.parsed.program, span.start).find(
        isInvalidPatternQuote,
    );
    return quoted && isSameSpan(quoted, span)
        ? diagnosticFix(
              doc,
              diagnostic,
              { ...span, text: backtickedPattern(quoted) },
              { isPreferred: true, title: 'Replace quotes with backticks' },
          )
        : null;
}

/** Offers a one-click migration when a legacy `.sl` patch fails `.sl2` top-level rules. */
function legacyMigrationFix(
    doc: OpenDocumentState,
    diagnostic: Diagnostic,
): CodeAction | null {
    if (!needsSl2Migration(doc.text)) {
        return null;
    }
    const migrated = migrateSlToSl2(doc.text);
    if (migrated === doc.text) {
        return null;
    }
    return diagnosticFix(
        doc,
        diagnostic,
        { end: doc.text.length, start: 0, text: migrated },
        { isPreferred: true, title: 'Migrate legacy patch to .sl2' },
    );
}

/** The actions that fix `diagnostics`; those that need types use `checker`. */
async function diagnosticFixes(
    doc: OpenDocumentState,
    diagnostics: readonly Diagnostic[],
    checker: CheckerContext | null,
): Promise<CodeAction[]> {
    let offeredMigration = false;
    const fixes = await Promise.all(
        diagnostics.map(async (diagnostic) => {
            if (diagnostic.code === DIAGNOSTIC_CODES.PATTERN_QUOTE) {
                return patternQuoteFix(doc, diagnostic);
            }
            if (
                diagnostic.code === DIAGNOSTIC_CODES.PATCH_SYNTAX &&
                !offeredMigration
            ) {
                offeredMigration = true;
                return legacyMigrationFix(doc, diagnostic);
            }
            return spellingFix(doc, diagnostic, checker);
        }),
    );
    return fixes.filter((fix) => fix !== null);
}

/**
 * The quick fixes at a place in a patch, in parts that are ready or fail one by
 * one: for the errors there, then for the controls that could be there.
 */
export function quickFixes(
    ctx: RequestContext,
    doc: OpenDocumentState,
    params: CodeActionParams,
): Promise<CodeAction[]>[] {
    const { diagnostics } = params.context;
    const plain = diagnostics.filter((one) => !needsNames(one));
    const unnamed = diagnostics.filter(needsNames);
    const cursor = offsetRangeFromLspRange(doc.lines, params.range).start;
    const parts = [diagnosticFixes(doc, plain, null)];
    if (unnamed.length > 0) {
        parts.push(
            ctx.services.checker.withChecker(
                doc,
                { signal: ctx.signal, timeoutMs: REFACTOR_TIMEOUT_MS },
                (checker) => diagnosticFixes(doc, unnamed, checker),
            ),
        );
    }
    return [...parts, controlQuickFixes(ctx, doc, cursor)];
}
