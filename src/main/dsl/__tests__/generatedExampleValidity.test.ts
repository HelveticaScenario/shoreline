/**
 * Every documented code example (modules, globals, types, video, and guide
 * chapters) is a valid patch a user can copy out of the app:
 *  1. it parses strictly and validates with zero diagnostics;
 *  2. Format Document keeps its program the same;
 *  3. it runs through `runPatch` without error and gives a graph that passes
 *     the engine's own `validatePatchGraph`;
 *  4. every module it creates carries its top-level binding's prefix.
 * A failure here means an example does not work. Fix it at its source.
 * docsExamples.test.ts checks the types of the same examples.
 */

import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import schemas from '@modular/core/schemas.json';
import { parseSyx, validatePatchGraph } from '@modular/core';
import { parseShoreline, validateShorelineAst } from '@shoreline/lang';
import { sameProgram } from '../../../lang/sameProgram';
import { formatShorelineText } from '../../../lsp/formatting';
import { compilePatch } from '../../../lsp/__tests__/tscCompiler';
import {
    DEFAULT_PRETTIER_OPTIONS,
    resolvePrettierOptions,
} from '../../../shared/dsl/prettierOptions';
import { type DSLExecutionOptions, executePatchScript } from '../executor';
import { compiledPatch, loadWav } from './runPatch';
import { PATCH_EXAMPLES } from './patchExamples';

// Examples run with stub audio files and the bundled DX7 voices.

const stubLoadMediaAudio: NonNullable<DSLExecutionOptions['loadMediaAudio']> = (
    path,
) => ({ ...loadWav(`media:${path}`), bitDepth: 32 });

const stubLoadDrawing: NonNullable<DSLExecutionOptions['loadDrawing']> = (
    path,
) => ({ mtime: 0, path });
/** Reads the bundled `.syx` files, which is all examples play. */
const loadBuiltinSyx: NonNullable<DSLExecutionOptions['loadSyx']> = (path) =>
    parseSyx(readFileSync(join(__dirname, '../../../../assets', path)));

const EXECUTION_OPTIONS: DSLExecutionOptions = {
    loadSyx: loadBuiltinSyx,
    loadMediaAudio: stubLoadMediaAudio,
    loadDrawing: stubLoadDrawing,
    sampleRate: 48_000,
    workspaceRoot: '/workspace',
    loadWav,
};

/**
 * Module types the host builds without a binding prefix: clock, mixer and
 * track stages, control smoothing and video plumbing.
 */
const HOST_PLUMBING_TYPES = new Set([
    '$amp',
    '$clock',
    '$gain',
    '$left',
    '$mix',
    '$mono',
    '$pan',
    '$right',
    '$setLanes',
    '$signal',
    '_smoothControl',
    '_trackGate',
    '_videoPlayhead',
    '_videoTap',
]);

describe('every code example evaluates to a valid patch', () => {
    test('the examples are found', () => {
        expect(PATCH_EXAMPLES.length).toBeGreaterThan(500);
    });

    test.each(PATCH_EXAMPLES)('$title', async ({ code }) => {
        const parsed = parseShoreline(code, { cache: false, recover: false });
        expect(parsed.recovered).toBe(false);
        expect(parsed.diagnostics).toEqual([]);
        expect(validateShorelineAst(parsed).diagnostics).toEqual([]);

        const formatted = await formatShorelineText(
            code,
            resolvePrettierOptions(DEFAULT_PRETTIER_OPTIONS),
        );
        const reparsed = parseShoreline(formatted, {
            cache: false,
            recover: false,
        });
        expect(reparsed.diagnostics).toEqual([]);
        expect(sameProgram(parsed, reparsed)).toBe(true);

        let result: ReturnType<typeof executePatchScript>;
        try {
            result = executePatchScript(
                compiledPatch(code, compilePatch(code)),
                schemas,
                EXECUTION_OPTIONS,
            );
        } catch (error) {
            throw new Error(
                `Example failed to execute:\n\n${code}\n\n→ ${
                    error instanceof Error ? error.message : String(error)
                }`,
                { cause: error },
            );
        }

        const errors = validatePatchGraph(result.patch);
        if (errors.length > 0) {
            const detail = errors
                .map((e) => `  • ${e.field}: ${e.message}`)
                .join('\n');
            throw new Error(
                `Example built an invalid patch:\n\n${code}\n\n${detail}`,
            );
        }

        const unprefixedUserModules = result.patch.modules.filter(
            (m) =>
                !m.id.includes('/') &&
                !m.id.startsWith('ROOT_') &&
                !m.id.startsWith('__') &&
                !HOST_PLUMBING_TYPES.has(m.moduleType),
        );
        expect(
            unprefixedUserModules.map((m) => `${m.id} (${m.moduleType})`),
        ).toEqual([]);
    });
});
