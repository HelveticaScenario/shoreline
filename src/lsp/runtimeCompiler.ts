import type { ModuleSchema } from '@modular/core';
import {
    buildRunTable,
    diagnostic,
    GENERATED_NAMES,
    GENERATED_WORDS,
    loweredSpanToPatch,
    lowerShoreline,
    parseShoreline,
    trackOfValueName,
    unrunnableForms,
    type CompileResult,
    type LoweredResult,
    type ParseResult,
    type RunTable,
    type ValidationResult,
} from '@shoreline/lang';
import {
    DiagnosticCategory,
    type Diagnostic,
    type TranspileOutput,
} from 'typescript-7/async';
import type { CompileForRuntimeRequest } from './protocol';
import type { ServerServices } from './serverServices';

/** Diagnostics carry their category as a plain number. */
const ERROR: number = DiagnosticCategory.Error;

/** The comment naming the source map, which ends `transpileModule`'s output. */
const SOURCE_MAP_COMMENT = /(?:^|\n)\/\/# sourceMappingURL=\S*\s*$/;

/** A patch runs in a strict function, so its own directive says nothing. */
const STRICT_DIRECTIVE = /^"use strict";/;

type Refusal = Extract<CompileResult, { status: 'refused' }>;

/** Code lowered by its caller carries none of its patch's run facts. */
const NO_RUN_TABLE: RunTable = {
    bindings: [],
    calls: [],
    controlErrors: [],
    controls: [],
    interpolations: [],
};

/** A patch as TypeScript, with what its text says about the run. */
export interface LoweredPatch {
    source: string;
    lowered: LoweredResult;
    runTable: RunTable;
}

/** Lowers `parsed` to run, unless it has errors. */
export function lowerPatch(
    parsed: ParseResult,
    schemas: readonly ModuleSchema[],
    validation?: ValidationResult,
): { status: 'ok'; patch: LoweredPatch } | Refusal {
    const { source } = parsed;
    const lowered = lowerShoreline(parsed, 'runtime', validation);
    const runTable = buildRunTable(parsed, schemas);
    const diagnostics = [
        ...lowered.validation.diagnostics,
        ...runTable.controlErrors,
        ...unrunnableForms(parsed),
    ];
    return diagnostics.length > 0
        ? { diagnostics, status: 'refused' }
        : { patch: { lowered, runTable, source }, status: 'ok' };
}

/** `transpileModule`'s output as code to run, or the errors it found. */
function runnableCode(
    output: TranspileOutput,
): { errors: Diagnostic[] } | { jsCode: string; sourceMapText: string } {
    const errors = (output.diagnostics ?? []).filter(
        ({ category }) => category === ERROR,
    );
    if (errors.length > 0) {
        return { errors };
    }
    return {
        jsCode: output.outputText
            .replace(SOURCE_MAP_COMMENT, '\n')
            .replace(STRICT_DIRECTIVE, ''),
        sourceMapText: output.sourceMapText ?? '',
    };
}

/** What `transpileModule` made of a lowered patch, or the errors it found. */
export function emittedPatch(
    { lowered, runTable, source }: LoweredPatch,
    output: TranspileOutput,
): CompileResult {
    const code = runnableCode(output);
    if ('errors' in code) {
        return {
            diagnostics: code.errors.map(({ end, pos, text }) =>
                diagnostic(
                    'SYNTAX',
                    loweredSpanToPatch(
                        lowered,
                        { end, start: pos },
                        source.length,
                    ),
                    cleanDiagnosticText(text, lowered),
                ),
            ),
            status: 'refused',
        };
    }
    return {
        compiled: {
            ...code,
            loweredCode: lowered.code,
            runTable,
            segments: lowered.segments,
            source,
            trackCallSpans: lowered.trackCallSpans,
        },
        status: 'ok',
    };
}

function cleanDiagnosticText(text: string, lowered: LoweredResult): string {
    return text.replace(GENERATED_NAMES, (name) => {
        const trackIndex = trackOfValueName(name);
        if (trackIndex !== null) {
            return lowered.trackCallSpans[trackIndex]?.label.name ?? 'track';
        }
        return GENERATED_WORDS.get(name) ?? name;
    });
}

/**
 * Transpiles code a caller lowered itself. It has no patch text here, so its
 * errors are at offsets in `code`, for the caller to map with its lowering.
 */
async function transpileLowered(
    services: ServerServices,
    code: string,
): Promise<CompileResult> {
    const transpiled = runnableCode(
        await services.bridge.transpileModule(code),
    );
    if ('errors' in transpiled) {
        return {
            diagnostics: transpiled.errors.map(({ end, pos, text }) =>
                diagnostic(
                    'SYNTAX',
                    { end: Math.max(pos + 1, end), start: pos },
                    text,
                ),
            ),
            status: 'refused',
        };
    }
    return {
        compiled: {
            ...transpiled,
            loweredCode: code,
            runTable: NO_RUN_TABLE,
            segments: [],
            source: code,
            trackCallSpans: [],
        },
        status: 'ok',
    };
}

/**
 * Compiles a patch for Main to run. An open document with the same text is
 * already parsed and checked.
 */
export async function compilePatchForRuntime(
    services: ServerServices,
    { preLowered, source, uri }: CompileForRuntimeRequest,
): Promise<CompileResult> {
    try {
        if (preLowered) {
            return await transpileLowered(services, source);
        }
        const doc = uri ? services.docs.get(uri) : undefined;
        const known = doc?.text === source ? doc : undefined;
        const result = lowerPatch(
            known?.parsed ?? parseShoreline(source, { recover: true }),
            services.getSchemas(),
            known?.validation,
        );
        if (result.status === 'refused') {
            return result;
        }
        const { patch } = result;
        const output = await services.bridge.transpileModule(
            patch.lowered.code,
        );
        return emittedPatch(patch, output);
    } catch (err) {
        return {
            reason: err instanceof Error ? err.message : String(err),
            status: 'unavailable',
        };
    }
}
