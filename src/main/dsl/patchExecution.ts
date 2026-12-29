import type { ModuleSchema, PatchGraph, ValidationError } from '@modular/core';
import {
    analysePatch,
    compiledPatch,
    lowerSlotsForRuntime,
    type ShorelineDiagnostic,
    type TranspileResult,
} from '@shoreline/lang';
import {
    executePatchScript,
    type DSLExecutionOptions,
    type DSLExecutionResult,
} from './executor';
import { patchRefusal } from './patchRefusal';
import { errorPlaces } from './slots/errorPlaces';
import { editorTreeOf, locationRemap } from './slots/locationRemap';

export interface PatchTranspiler {
    transpile(loweredCode: string): Promise<TranspileResult>;
}

export interface PatchExecutionOptions extends DSLExecutionOptions {
    /**
     * The text in the editor, when it differs from the source: in a session a
     * performer's update leaves out the edits of others. Errors name its lines.
     */
    editorSource?: string;
    /** Checks the graph, as the engine does; its errors refuse the patch. */
    validatePatch?: (patch: PatchGraph) => readonly ValidationError[];
}

export interface ExecutedPatch {
    status: 'ok';
    execution: DSLExecutionResult;
    /** Moves the locations in `execution` onto the text an editor holds. */
    remapForEditor: (editorSource: string) => void;
}

export interface RefusedPatch {
    status: 'refused';
    /** What refused it, placed in the source; empty when `errors` say why. */
    diagnostics: readonly ShorelineDiagnostic[];
    /** What refused it, naming lines of the text in the editor. */
    errors: readonly string[];
    /** The graph the validator refused, and why, when it did. */
    rejected?: {
        execution: DSLExecutionResult;
        errors: readonly ValidationError[];
    };
}

export type PatchExecution =
    ExecutedPatch | RefusedPatch | { status: 'unavailable'; reason: string };

export const validationMessage = ({ field, message }: ValidationError) =>
    `${field}: ${message}`;

/**
 * Compiles and executes the patch `source`. Any error in the syntax, the run or
 * the graph refuses all of it.
 */
export async function executePatch(
    source: string,
    schemas: ModuleSchema[],
    transpiler: PatchTranspiler,
    options: PatchExecutionOptions = {},
): Promise<PatchExecution> {
    const { editorSource = source, validatePatch } = options;
    const { diagnostics, runTable, tree } = analysePatch(source, schemas);
    let knownPlaces: ReturnType<typeof errorPlaces> | undefined;
    const places = () =>
        (knownPlaces ??= errorPlaces(
            tree,
            editorSource === source ? tree : editorTreeOf(editorSource),
        ));
    const refused = (
        why: Partial<Omit<RefusedPatch, 'status'>>,
    ): RefusedPatch => ({
        diagnostics: [],
        errors: [],
        status: 'refused',
        ...why,
    });
    const refusedFor = (found: readonly ShorelineDiagnostic[]) =>
        refused(
            editorSource === source
                ? { diagnostics: found }
                : {
                      errors: [
                          patchRefusal(source, found, places().suffixAt)
                              .message,
                      ],
                  },
        );

    if (diagnostics.length > 0) {
        return refusedFor(diagnostics);
    }
    const lowered = lowerSlotsForRuntime(tree);
    const result = compiledPatch(
        lowered,
        runTable,
        await transpiler.transpile(lowered.code),
    );
    if (result.status === 'unavailable') {
        return result;
    }
    if (result.status === 'refused') {
        return refusedFor(result.diagnostics);
    }

    let execution: DSLExecutionResult;
    try {
        execution = executePatchScript(result.compiled, schemas, {
            ...options,
            namedLine: (line) => places().namedLine(line),
        });
    } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return refused({ errors: [message] });
    }

    const invalid = validatePatch?.(execution.patch) ?? [];
    if (invalid.length > 0) {
        const lineOf = ({ moduleId }: ValidationError) => {
            const at =
                moduleId === undefined
                    ? undefined
                    : execution.sourceLocationMap.get(moduleId)?.offset;
            return at === undefined
                ? ''
                : places().suffixAt({ end: at, start: at });
        };
        return refused({
            errors: invalid.map(
                (error) => validationMessage(error) + lineOf(error),
            ),
            rejected: { errors: invalid, execution },
        });
    }

    const remapForEditor = locationRemap(execution, tree);
    remapForEditor(editorSource);
    return { execution, remapForEditor, status: 'ok' };
}
