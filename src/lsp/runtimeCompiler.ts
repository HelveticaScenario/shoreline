import type { ModuleSchema } from '@modular/core';
import {
    buildRunTable,
    diagnostic,
    dialectForPath,
    GENERATED_NAMES,
    GENERATED_WORDS,
    loweredToPatch,
    lowerShoreline,
    parseShoreline,
    trackOfValueName,
    unrunnableForms,
    type CompileResult,
    type LoweredResult,
    type ParseResult,
    type PatchDialect,
    type RunTable,
    type ShorelineDiagnostic,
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

/** A patch as TypeScript, with what its text says about the run. */
export interface LoweredPatch {
    source: string;
    dialect: PatchDialect;
    lowered: LoweredResult;
    runTable: RunTable;
}

/** Lowers `parsed` to run, unless it has errors. */
export function lowerPatch(
    parsed: ParseResult,
    schemas: readonly ModuleSchema[],
    validation?: ValidationResult,
): { status: 'ok'; patch: LoweredPatch } | Refusal {
    const { dialect, source } = parsed;
    const lowered = lowerShoreline(parsed, 'runtime', validation);
    const runTable = buildRunTable(parsed, schemas);
    const diagnostics = [
        ...lowered.validation.diagnostics,
        ...runTable.controlErrors,
        ...unrunnableForms(parsed),
    ];
    return diagnostics.length > 0
        ? { diagnostics, status: 'refused' }
        : { patch: { dialect, lowered, runTable, source }, status: 'ok' };
}

/** What `transpileModule` made of a lowered patch, or the errors it found. */
export function emittedPatch(
    { dialect, lowered, runTable, source }: LoweredPatch,
    output: TranspileOutput,
): CompileResult {
    const errors = (output.diagnostics ?? []).filter(
        ({ category }) => category === ERROR,
    );
    if (errors.length > 0) {
        return {
            diagnostics: errors.map((e) => emitDiagnostic(source, lowered, e)),
            status: 'refused',
        };
    }
    return {
        compiled: {
            dialect,
            jsCode: output.outputText
                .replace(SOURCE_MAP_COMMENT, '\n')
                .replace(STRICT_DIRECTIVE, ''),
            loweredCode: lowered.code,
            runTable,
            segments: lowered.segments,
            source,
            sourceMapText: output.sourceMapText ?? '',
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

function emitDiagnostic(
    source: string,
    lowered: LoweredResult,
    { end, pos, text }: Pick<Diagnostic, 'end' | 'pos' | 'text'>,
): ShorelineDiagnostic {
    // Generated text outside a track stands for the patch text it comes before.
    const offset = (at: number) =>
        loweredToPatch(lowered.spanMap, lowered.trackCallSpans, at) ??
        lowered.segments.find((s) => s.virtualStart >= at)?.originalStart ??
        source.length;
    const start = offset(pos);
    const last = offset(Math.max(pos, end - 1));
    return diagnostic(
        'SYNTAX',
        { end: Math.max(start, last + 1), start },
        cleanDiagnosticText(text, lowered),
    );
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
            const output = await services.bridge.transpileModule(source);
            const errors = (output.diagnostics ?? []).filter(
                ({ category }) => category === ERROR,
            );
            if (errors.length > 0) {
                return {
                    diagnostics: errors.map((e) =>
                        diagnostic(
                            'SYNTAX',
                            { end: Math.max(e.pos + 1, e.end), start: e.pos },
                            e.text,
                        ),
                    ),
                    status: 'refused',
                };
            }
            return {
                compiled: {
                    dialect: dialectForPath(uri),
                    jsCode: output.outputText
                        .replace(SOURCE_MAP_COMMENT, '\n')
                        .replace(STRICT_DIRECTIVE, ''),
                    loweredCode: source,
                    runTable: {
                        bindings: [],
                        calls: [],
                        controlErrors: [],
                        controls: [],
                        interpolations: [],
                    },
                    segments: [],
                    source,
                    sourceMapText: output.sourceMapText ?? '',
                    trackCallSpans: [],
                },
                status: 'ok',
            };
        }
        const doc = uri ? services.docs.get(uri) : undefined;
        const known = doc?.text === source ? doc : undefined;
        const dialect = dialectForPath(uri);
        const result = lowerPatch(
            known?.parsed ?? parseShoreline(source, { dialect, recover: true }),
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
