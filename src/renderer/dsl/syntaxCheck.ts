/**
 * Returns parse/Stage-1 syntax errors in a Shoreline source buffer.
 */
import { parseShoreline, type ShorelineDiagnostic } from '@shoreline/lang';

export function syntaxErrors(source: string): readonly ShorelineDiagnostic[] {
    return parseShoreline(source, { recover: true }).diagnostics;
}
