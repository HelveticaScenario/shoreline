import type { SpanMapSegment } from 'typescript-7/ast';
import type { ShorelineDiagnostic } from './ast';
import type { TrackCallSpan } from './lower';
import type { RunTable } from './runTable';

/** A patch ready to run, and what maps its positions back to its text. */
export interface CompiledPatch {
    source: string;
    /** Ends without a source map comment. */
    jsCode: string;
    /** Maps `jsCode` to `loweredCode`. */
    sourceMapText: string;
    loweredCode: string;
    segments: readonly SpanMapSegment[];
    trackCallSpans: readonly TrackCallSpan[];
    runTable: RunTable;
}

/** Why a patch, or the code lowered from it, does not run. */
type NotCompiled =
    /** The code is wrong: show these and run nothing. */
    | { status: 'refused'; diagnostics: ShorelineDiagnostic[] }
    /** The compiler could not answer, for the reason given as a sentence. */
    | { status: 'unavailable'; reason: string };

export type CompileResult =
    { status: 'ok'; compiled: CompiledPatch } | NotCompiled;

/**
 * Lowered TypeScript as JavaScript to run. The errors of a refusal are at
 * offsets in the lowered code, for its lowering to map to the patch.
 */
export type TranspileResult =
    | {
          status: 'ok';
          /** Ends without a source map comment. */
          jsCode: string;
          /** Maps `jsCode` to the lowered code. */
          sourceMapText: string;
      }
    | NotCompiled;
