import schemas from '@modular/core/schemas.json';
import {
    parseShoreline,
    type CompileResult,
    type PatchDialect,
} from '@shoreline/lang';
import { API, type TranspileOutput } from 'typescript-7/sync';
import { afterAll } from 'vitest';
import { emittedPatch, lowerPatch } from '../runtimeCompiler';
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

/** Compiles a patch as the language server does, but without waiting. */
export function compilePatch(
    source: string,
    dialect: PatchDialect = 'sl',
): CompileResult {
    const result = lowerPatch(
        parseShoreline(source, { dialect, recover: true }),
        schemas,
    );
    return result.status === 'refused'
        ? result
        : emittedPatch(result.patch, transpile(result.patch.lowered.code));
}
