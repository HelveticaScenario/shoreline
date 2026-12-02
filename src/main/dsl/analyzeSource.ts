/**
 * Source Analysis Orchestration
 *
 * Thin entry point that parses the patch once and runs the argument span
 * analyzer and call site span analyzer over the same tree.
 */
import type { ModuleSchema } from '@modular/core';
import { LineIndex, parseShoreline } from '@shoreline/lang';
import type { AnalysisResult } from './sourceAnalysisTypes';
import { analyzeArgumentSpans } from './argumentSpanAnalyzer';
import { analyzeCallSiteSpans } from './callSiteSpanAnalyzer';

export type {
    SourceSpan,
    ResolvedInterpolation,
    InterpolationResolutionMap,
    CallSiteSpans,
    CallSiteKey,
    SpanRegistry,
    CallExpressionSpan,
    CallSiteSpanRegistry,
    AnalysisResult,
} from './sourceAnalysisTypes';
export {
    setActiveInterpolationResolutions,
    getActiveInterpolationResolutions,
} from './sourceAnalysisTypes';

/**
 * Analyze DSL source code and build registries for argument locations
 * and call expression spans.
 */
export function analyzeSourceSpans(
    source: string,
    schemas: ModuleSchema[],
): AnalysisResult {
    const parsed = parseShoreline(source, { recover: true });
    const lines = new LineIndex(source);
    const { registry, interpolationResolutions } = analyzeArgumentSpans(
        parsed,
        schemas,
        lines,
    );
    const callSiteSpans = analyzeCallSiteSpans(parsed, lines);
    return { callSiteSpans, interpolationResolutions, registry };
}
