import type { SpanMapSegment } from 'typescript-7/ast';
import type { ShorelineDiagnostic } from './ast';
import type { PatchDialect } from './dialect';
import type { TrackCallSpan } from './lower';
import type { RunTable } from './runTable';

/** A patch ready to run, and what maps its positions back to its text. */
export interface CompiledPatch {
    source: string;
    dialect?: PatchDialect;
    /** Ends without a source map comment. */
    jsCode: string;
    /** Maps `jsCode` to `loweredCode`. */
    sourceMapText: string;
    loweredCode: string;
    segments: readonly SpanMapSegment[];
    trackCallSpans: readonly TrackCallSpan[];
    runTable: RunTable;
}

export type CompileResult =
    | { status: 'ok'; compiled: CompiledPatch }
    /** The patch is wrong: show these and run nothing. */
    | { status: 'refused'; diagnostics: ShorelineDiagnostic[] }
    /** The compiler could not answer, for the reason given as a sentence. */
    | { status: 'unavailable'; reason: string };
