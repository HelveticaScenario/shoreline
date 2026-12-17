/**
 * Type-checks every documented code example rewritten to `.sl2` through the
 * real `shoreline-lsp` server (`shoreline-v2.d.ts` + `patches-v2/tsconfig.json`).
 * Mirrors `src/main/languageService/__tests__/docsExamples.test.ts` for `.sl2`.
 */
import { expect, test } from 'vitest';
import { PATCH_EXAMPLES } from '../../main/dsl/__tests__/patchExamples';
import { setUpDiagnostics } from './diagnosticsHarness';

const { problemsIn } = setUpDiagnostics('.sl2');

const PROBE = "const _sl2Probe = 'probe' satisfies number";
const PROBE_ERROR = [
    1360,
    'satisfies',
    "Type 'string' does not satisfy the expected type 'number'.",
];

test.each(PATCH_EXAMPLES)('$title', async ({ code }) => {
    expect(await problemsIn(`${code}\n${PROBE}`)).toEqual([PROBE_ERROR]);
});
