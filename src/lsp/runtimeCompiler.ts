import {
    extractCallSiteLiterals,
    lowerShoreline,
    parseShoreline,
    validateShorelineAst,
} from '@shoreline/lang';
import type { DocumentStore } from './documentStore';
import type {
    CompileForRuntimeRequest,
    CompileForRuntimeResponse,
} from './protocol';
import type { TscBridge } from './tscBridge';

/**
 * Compiles a Shoreline patch for the Main `node:vm` runtime, reusing the
 * cached Stage 1 AST when `(uri, version)` matches an open editor buffer.
 */
export async function compilePatchForRuntime(
    docs: DocumentStore,
    bridge: TscBridge,
    req: CompileForRuntimeRequest,
): Promise<CompileForRuntimeResponse> {
    try {
        const cachedDoc = req.uri ? docs.get(req.uri) : undefined;
        const parsed =
            cachedDoc &&
            (req.version === undefined || cachedDoc.version === req.version) &&
            cachedDoc.text === req.source
                ? cachedDoc.parsed
                : parseShoreline(req.source, { recover: true });

        const validation = validateShorelineAst(
            parsed.program,
            req.source,
            parsed.diagnostics,
        );
        const lowered = lowerShoreline(parsed, 'runtime', validation);
        const callSiteLiterals = extractCallSiteLiterals(
            parsed.program,
            req.source,
        );

        if (lowered.diagnostics.length > 0) {
            return {
                callSiteLiterals,
                diagnostics: lowered.diagnostics,
                jsCode: '',
                loweredCode: lowered.code,
                requestId: req.requestId,
                segments: lowered.segments,
                trackCallSpans: lowered.trackCallSpans,
                type: 'compileForRuntimeResult',
            };
        }

        const transpiled = await bridge.transpileModule(
            lowered.code,
            'patch.ts',
        );

        return {
            callSiteLiterals,
            diagnostics: lowered.diagnostics,
            jsCode: transpiled.outputText,
            loweredCode: lowered.code,
            requestId: req.requestId,
            segments: lowered.segments,
            sourceMapText: transpiled.sourceMapText,
            trackCallSpans: lowered.trackCallSpans,
            type: 'compileForRuntimeResult',
        };
    } catch (err) {
        return {
            callSiteLiterals: [],
            diagnostics: [],
            error: err instanceof Error ? err.message : String(err),
            jsCode: '',
            loweredCode: '',
            requestId: req.requestId,
            segments: [],
            trackCallSpans: [],
            type: 'compileForRuntimeResult',
        };
    }
}
