/**
 * Type-checks every documented code example rewritten to `.sl2` through the
 * real `shoreline-lsp` server (`shoreline-v2.d.ts` + `patches-v2/tsconfig.json`).
 * Mirrors `src/main/languageService/__tests__/docsExamples.test.ts` for `.sl2`.
 */
import { expect, test } from 'vitest';
import { PATCH_EXAMPLES } from '../../main/dsl/__tests__/patchExamples';
import { rewriteSlToSl2 } from '../../main/dsl/__tests__/sl2ExampleRewriter';
import { setUpDiagnostics } from './diagnosticsHarness';

const { problemsIn } = setUpDiagnostics('.sl2');

const PROBE = "const _sl2Probe = 'probe' satisfies number";
const PROBE_ERROR = [
    1360,
    'satisfies',
    "Type 'string' does not satisfy the expected type 'number'.",
];

const SL2_EXAMPLES = PATCH_EXAMPLES.map(({ code, title }) => ({
    sl2: rewriteSlToSl2(code, title),
    title,
}));

test.each(SL2_EXAMPLES)('$title', async ({ sl2 }) => {
    expect(await problemsIn(`${sl2}\n${PROBE}`)).toEqual([PROBE_ERROR]);
});
