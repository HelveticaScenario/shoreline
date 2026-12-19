import schemas from '@modular/core/schemas.json';
import {
    buildPatchDocumentTree,
    buildRunTable,
    loweredSpanToPatch,
    lowerSlotsForRuntime,
    parseShoreline,
    unrunnableForms,
    type CompileResult,
    type LoweredSlotsResult,
    type RunTable,
    type TranspileResult,
} from '@shoreline/lang';
import { API, type TranspileOutput } from 'typescript-7/sync';
import { afterAll } from 'vitest';
import { transpiledCode } from '../runtimeCompiler';
import { TRANSPILE_OPTIONS } from '../transpileOptions';

let api: API | null = null;

afterAll(() => {
    api?.close();
    api = null;
});

/** Compiles TypeScript as the language server does, but without waiting. */
export function transpile(code: string): TranspileOutput {
    api ??= new API();
    return api.transpileModule(code, TRANSPILE_OPTIONS);
}

/** A patch lowered to run, as the app lowers it, with what its text says about the run. */
export interface LoweredRun {
    source: string;
    lowered: LoweredSlotsResult;
    runTable: RunTable;
}

/**
 * Lowers a patch with nothing broken in it as the app runs it, each slot on
 * its own, or refuses it.
 */
export function lowerForRun(source: string): LoweredRun | CompileResult {
    const parsed = parseShoreline(source, { recover: true });
    const runTable = buildRunTable(parsed, schemas);
    const extraDiagnostics = [
        ...runTable.controlErrors,
        ...unrunnableForms(parsed),
    ];
    const tree = buildPatchDocumentTree(parsed, { extraDiagnostics });
    const diagnostics = [...tree.validation.diagnostics, ...extraDiagnostics];
    if (diagnostics.length > 0) {
        return { diagnostics, status: 'refused' };
    }
    return { lowered: lowerSlotsForRuntime(tree), runTable, source };
}

/** The patch `run` was lowered from, as `emitted` compiled it. */
export function compiledRun(
    { lowered, runTable, source }: LoweredRun,
    emitted: TranspileResult,
): CompileResult {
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

/**
 * Compiles a patch as the app runs it, transpiled as the language server
 * does, but without waiting.
 */
export function compilePatch(source: string): CompileResult {
    const run = lowerForRun(source);
    return 'status' in run
        ? run
        : compiledRun(run, transpiledCode(transpile(run.lowered.code)));
}
