import { diagnostic, type TranspileResult } from '@shoreline/lang';
import { DiagnosticCategory, type TranspileOutput } from 'typescript-7/async';
import type { CompileForRuntimeRequest } from './protocol';
import { SONG_TRANSPILE_OPTIONS, TRANSPILE_OPTIONS } from './transpileOptions';
import type { ServerServices } from './serverServices';

/** Diagnostics carry their category as a plain number. */
const ERROR: number = DiagnosticCategory.Error;

/** The comment naming the source map, which ends `transpileModule`'s output. */
const SOURCE_MAP_COMMENT = /(?:^|\n)\/\/# sourceMappingURL=\S*\s*$/;

/** A patch runs in a strict function, so its own directive says nothing. */
const STRICT_DIRECTIVE = /^"use strict";/;

/** What `transpileModule` made of lowered code, or the errors it found. */
export function transpiledCode(output: TranspileOutput): TranspileResult {
    const errors = (output.diagnostics ?? []).filter(
        ({ category }) => category === ERROR,
    );
    if (errors.length > 0) {
        return {
            diagnostics: errors.map(({ end, pos, text }) =>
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
        jsCode: output.outputText
            .replace(SOURCE_MAP_COMMENT, '\n')
            .replace(STRICT_DIRECTIVE, ''),
        sourceMapText: output.sourceMapText ?? '',
        status: 'ok',
    };
}

/** Transpiles the code Main lowered from a patch, or a song script, for Main to run. */
export async function compilePatchForRuntime(
    services: ServerServices,
    { kind, source }: CompileForRuntimeRequest,
): Promise<TranspileResult> {
    const options =
        kind === 'song' ? SONG_TRANSPILE_OPTIONS : TRANSPILE_OPTIONS;
    try {
        return transpiledCode(
            await services.bridge.transpileModule(source, options),
        );
    } catch (err) {
        return {
            reason: err instanceof Error ? err.message : String(err),
            status: 'unavailable',
        };
    }
}
