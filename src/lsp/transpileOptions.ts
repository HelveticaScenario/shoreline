import { ScriptTarget } from 'typescript-7/ast';
import type { TranspileOptions } from 'typescript-7/async';

/** How every patch is compiled from TypeScript to JavaScript. */
export const TRANSPILE_OPTIONS: TranspileOptions = {
    compilerOptions: {
        erasableSyntaxOnly: false,
        sourceMap: true,
        target: ScriptTarget.ESNext,
        // Without it, the time grows with the square of the number of
        // declarations that have no written type.
        verbatimModuleSyntax: true,
    },
    fileName: 'patch.ts',
    reportDiagnostics: true,
};
