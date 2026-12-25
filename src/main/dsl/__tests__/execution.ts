import { validatePatchGraph } from '@modular/core';
import schemas from '@modular/core/schemas.json';
import { patchTranspiler } from '../../../lsp/__tests__/tscCompiler';
import {
    type ExecutedPatch,
    executePatch,
    type PatchExecutionOptions,
    type PatchTranspiler,
    type RefusedPatch,
} from '../patchExecution';

/** Compiles, executes and checks the patch `lines` as the app does. */
export const execute = (
    lines: string | readonly string[],
    options: PatchExecutionOptions = {},
    transpiler: PatchTranspiler = patchTranspiler,
) =>
    executePatch([lines].flat().join('\n'), schemas, transpiler, {
        sampleRate: 48_000,
        validatePatch: validatePatchGraph,
        ...options,
    });

/** `execute`, of a patch that runs. */
export async function executed(
    ...args: Parameters<typeof execute>
): Promise<ExecutedPatch> {
    const result = await execute(...args);
    if (result.status !== 'ok') {
        throw new Error(JSON.stringify(result));
    }
    return result;
}

/** `execute`, of a patch that is refused. */
export async function refused(
    ...args: Parameters<typeof execute>
): Promise<RefusedPatch> {
    const result = await execute(...args);
    if (result.status !== 'refused') {
        throw new Error(result.status);
    }
    return result;
}
