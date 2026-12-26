import type { ShorelineDiagnostic } from './ast';
import type { CompileResult, TranspileResult } from './compiledPatch';
import type { LoweredSlotsResult } from './slotLowering';
import { parseShoreline } from './parser';
import { buildRunTable, type RunTable } from './runTable';
import { buildPatchDocumentTree, type PatchDocumentTree } from './slotTree';
import { loweredSpanToPatch } from './sourceMap';
import { unrunnableForms } from './unrunnableForms';
import { validateShorelineAst } from './validator';

/** A patch read to run, with every error that refuses it. */
export interface PatchAnalysis {
    readonly diagnostics: readonly ShorelineDiagnostic[];
    readonly runTable: RunTable;
    readonly tree: PatchDocumentTree;
}

export function analysePatch(
    source: string,
    schemas: Parameters<typeof buildRunTable>[1],
): PatchAnalysis {
    const parsed = parseShoreline(source);
    const runTable = buildRunTable(parsed, schemas);
    const tree = buildPatchDocumentTree(parsed);
    return {
        diagnostics: [
            ...validateShorelineAst(parsed).diagnostics,
            ...runTable.controlErrors,
            ...unrunnableForms(parsed),
        ],
        runTable,
        tree,
    };
}

/**
 * The patch `lowered` came from, as `emitted` compiled it. The errors of a
 * refusal are at offsets in the patch.
 */
export function compiledPatch(
    lowered: LoweredSlotsResult,
    runTable: RunTable,
    emitted: TranspileResult,
): CompileResult {
    const { source } = lowered.tree;
    switch (emitted.status) {
        case 'refused':
            return {
                diagnostics: emitted.diagnostics.map((found) => ({
                    ...found,
                    ...loweredSpanToPatch(lowered, found, source.length),
                })),
                status: 'refused',
            };
        case 'unavailable':
            return emitted;
        case 'ok':
            return {
                compiled: {
                    jsCode: emitted.jsCode,
                    loweredCode: lowered.code,
                    runTable,
                    segments: lowered.segments,
                    source,
                    sourceMapText: emitted.sourceMapText,
                    trackCallSpans: lowered.trackCallSpans,
                },
                status: 'ok',
            };
    }
}
