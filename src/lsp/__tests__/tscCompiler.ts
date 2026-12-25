import schemas from '@modular/core/schemas.json';
import {
    analysePatch,
    compiledPatch,
    lowerSlotsForRuntime,
    type CompileResult,
    type LoweredSlotsResult,
    type RunTable,
} from '@shoreline/lang';
import { API, type TranspileOutput } from 'typescript-7/sync';
import { afterAll } from 'vitest';
import type { SlotSubprogramTranspiler } from '../../main/dsl/slotExecutor';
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

/** Compiles the program of a slot run as the language server does. */
export const slotTranspiler: SlotSubprogramTranspiler = {
    transpile: async (code) => transpiledCode(transpile(code)),
};

/** A patch lowered to run, as the app lowers it, with what its text says about the run. */
export interface LoweredRun {
    lowered: LoweredSlotsResult;
    runTable: RunTable;
}

/** Lowers a patch as the app runs it, or refuses it. */
export function lowerForRun(source: string): LoweredRun | CompileResult {
    const { diagnostics, runTable, tree } = analysePatch(source, schemas);
    return diagnostics.length > 0
        ? { diagnostics: [...diagnostics], status: 'refused' }
        : { lowered: lowerSlotsForRuntime(tree), runTable };
}

/**
 * Compiles a patch as the app runs it, transpiled as the language server
 * does, but without waiting.
 */
export function compilePatch(source: string): CompileResult {
    const run = lowerForRun(source);
    return 'status' in run
        ? run
        : compiledPatch(
              run.lowered,
              run.runTable,
              transpiledCode(transpile(run.lowered.code)),
          );
}
