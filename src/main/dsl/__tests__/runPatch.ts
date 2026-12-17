import schemas from '@modular/core/schemas.json';
import type {
    CompiledPatch,
    CompileResult,
    PatchDialect,
} from '@shoreline/lang';
import { compilePatch } from '../../../lsp/__tests__/tscCompiler';
import {
    type DSLExecutionOptions,
    type DSLExecutionResult,
    executePatchScript,
} from '../executor';
import { ARGUMENT_SPANS_KEY } from '../factories';
import { patchRefusal } from '../patchRefusal';

/** A WAV file of two channels when its name says stereo, else of one. */
export const loadWav: NonNullable<DSLExecutionOptions['loadWav']> = (path) => ({
    bitDepth: 16,
    channels: path.includes('stereo') ? 2 : 1,
    cuePoints: [],
    duration: 1,
    frameCount: 48_000,
    loops: [],
    mtime: 0,
    path,
    sampleRate: 48_000,
});

/** Each error that refuses `source`, with the text it is at. */
export function refusals(source: string): [text: string, message: string][] {
    const result = compilePatch(source);
    if (result.status !== 'refused') {
        throw new Error(result.status);
    }
    return result.diagnostics.map(({ end, message, start }) => [
        source.slice(start, end),
        message,
    ]);
}

/** What the app runs for `source`. Throws as the app does when it is refused. */
export function compiledPatch(
    source: string,
    result: CompileResult = compilePatch(source),
): CompiledPatch {
    switch (result.status) {
        case 'ok':
            return result.compiled;
        case 'refused':
            throw patchRefusal(source, result.diagnostics);
        case 'unavailable':
            throw new Error(result.reason);
    }
}

/** Compiles and runs a patch as the app does. */
export function runPatch(
    source: string,
    options: DSLExecutionOptions & { dialect?: PatchDialect } = {},
): DSLExecutionResult {
    const { dialect, ...execOptions } = options;
    return executePatchScript(
        compiledPatch(source, compilePatch(source, dialect)),
        schemas,
        {
            sampleRate: 48_000,
            workspaceRoot: '/workspace',
            ...execOptions,
        },
    );
}

/** The message `source` fails with, or null when it runs. */
export function runFailure(
    source: string,
    options: DSLExecutionOptions = {},
): string | null {
    try {
        runPatch(source, options);
        return null;
    } catch (error) {
        return (error as Error).message;
    }
}

/** The word of `source` at `offset`, past the `.` before it. */
export function wordAt(source: string, offset: number): string {
    return /^\.?([\w$]+)|^(.)/.exec(source.slice(offset))!.slice(1).join('');
}

/** The text of each argument of the modules `source` runs, in order. */
export function argumentTexts(source: string): string[] {
    return runPatch(source).patch.modules.flatMap(({ params }) =>
        Object.values(
            (params as Record<string, object>)[ARGUMENT_SPANS_KEY] ?? {},
        ).map(({ end, start }: { end: number; start: number }) =>
            source.slice(start, end),
        ),
    );
}
