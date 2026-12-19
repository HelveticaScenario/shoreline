/**
 * Every example in the docs, the guide and the DSL's declarations checks
 * without an error, as the editor shows it. generatedExampleValidity.test.ts
 * runs them.
 */
import { expect, test } from 'vitest';
import { PATCH_EXAMPLES } from '../../dsl/__tests__/patchExamples';
import { setUpDiagnostics } from '../../../lsp/__tests__/diagnosticsHarness';

const { errorsIn, problemsIn } = setUpDiagnostics();

const PROBE = "const _probe = 'probe' satisfies number";
const PROBE_ERROR = [
    1360,
    'satisfies',
    "Type 'string' does not satisfy the expected type 'number'.",
];

test('a patch with errors is reported', async () => {
    expect(await errorsIn('a: $saw($nope)\nb$q: $saw(1)')).toEqual([
        ['SL1002', 'q', '`b$q`: there is no track named q'],
        [2552, '$nope', expect.stringMatching(/^Cannot find name '\$nope'/)],
    ]);
});

// The type error added after each example shows that its types were checked:
// with no type checker there are no type errors at all. Nothing else may be
// reported but hints, not even the warning that part of the patch was not
// checked.
test.each(PATCH_EXAMPLES)('$title', async ({ code }) => {
    expect(await problemsIn(`${code}\n${PROBE}`)).toEqual([PROBE_ERROR]);
});
