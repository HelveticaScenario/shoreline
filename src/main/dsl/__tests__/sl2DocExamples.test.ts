/**
 * Rewrites every documented code example (modules, globals, types, video, and
 * guide chapters) into `.sl2` and verifies:
 *  1. strict `.sl2` parse + AST validation with zero diagnostics;
 *  2. Prettier `.sl2` formatting preserves the AST (`sameProgram`);
 *  3. compilation, runtime execution, and Rust `validatePatchGraph` succeed;
 *  4. every user-created module ID carries its top-level binding prefix.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { parseSyx, validatePatchGraph } from '@modular/core';
import schemas from '@modular/core/schemas.json';
import { parseShoreline, validateShorelineAst } from '@shoreline/lang';
import { sameProgram } from '../../../lang/sameProgram';
import { formatShorelineText } from '../../../lsp/formatting';
import { compilePatch } from '../../../lsp/__tests__/tscCompiler';
import {
    DEFAULT_PRETTIER_OPTIONS,
    resolvePrettierOptions,
} from '../../../shared/dsl/prettierOptions';
import { executePatchScript, type DSLExecutionOptions } from '../executor';
import { patchRefusal } from '../patchRefusal';
import { PATCH_EXAMPLES } from './patchExamples';
import { loadWav } from './runPatch';
import { rewriteSlToSl2 } from './sl2ExampleRewriter';

const stubLoadMediaAudio: NonNullable<DSLExecutionOptions['loadMediaAudio']> = (
    path,
) => ({ ...loadWav(`media:${path}`), bitDepth: 32 });

const stubLoadDrawing: NonNullable<DSLExecutionOptions['loadDrawing']> = (
    path,
) => ({ mtime: 0, path });

const loadBuiltinSyx: NonNullable<DSLExecutionOptions['loadSyx']> = (path) =>
    parseSyx(readFileSync(join(__dirname, '../../../../assets', path)));

const EXECUTION_OPTIONS: DSLExecutionOptions = {
    loadDrawing: stubLoadDrawing,
    loadMediaAudio: stubLoadMediaAudio,
    loadSyx: loadBuiltinSyx,
    loadWav,
    sampleRate: 48_000,
    workspaceRoot: '/workspace',
};

const SL2_EXAMPLES = PATCH_EXAMPLES.map(({ code, title }) => ({
    original: code,
    sl2: rewriteSlToSl2(code, title),
    title,
}));

function runSl2(source: string) {
    const result = compilePatch(source, 'sl2');
    if (result.status !== 'ok') {
        if (result.status === 'refused') {
            throw patchRefusal(source, result.diagnostics);
        }
        throw new Error(result.reason);
    }
    return executePatchScript(result.compiled, schemas, EXECUTION_OPTIONS);
}

describe('all docs and guide examples rewritten to .sl2', () => {
    test('examples are collected and rewritten', () => {
        expect(SL2_EXAMPLES.length).toBeGreaterThan(500);
    });

    test.each(SL2_EXAMPLES)('$title', async ({ sl2 }) => {
        // 1. Strict .sl2 parse and AST validation
        const parsed = parseShoreline(sl2, {
            cache: false,
            dialect: 'sl2',
            recover: false,
        });
        expect(parsed.recovered).toBe(false);
        expect(parsed.diagnostics).toEqual([]);
        const validation = validateShorelineAst(parsed);
        expect(validation.diagnostics).toEqual([]);

        // 2. Prettier formatting round-trip in .sl2
        const formatted = await formatShorelineText(
            sl2,
            resolvePrettierOptions(DEFAULT_PRETTIER_OPTIONS),
            'sl2',
        );
        const reparsed = parseShoreline(formatted, {
            cache: false,
            dialect: 'sl2',
            recover: false,
        });
        expect(reparsed.diagnostics).toEqual([]);
        expect(sameProgram(parsed, reparsed)).toBe(true);

        // 3. Compile, execute, and validate with Rust engine
        let result: ReturnType<typeof runSl2>;
        try {
            result = runSl2(sl2);
        } catch (error) {
            throw new Error(
                `Example failed to execute in .sl2:\n\n${sl2}\n\n→ ${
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
                `Example built an invalid patch in .sl2:\n\n${sl2}\n\n${detail}`,
            );
        }

        // 4. Verify no user-authored module escaped without a binding prefix.
        // Host-internal plumbing (ROOT_*, __*, sliders/buttons/video CV, and
        // `toPatch()` track mixdown stages) is expected to remain unprefixed.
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
        const unprefixedUserModules = result.patch.modules.filter(
            (m) =>
                !m.id.includes('/') &&
                !m.id.startsWith('ROOT_') &&
                !m.id.startsWith('__') &&
                !m.id.startsWith('slider_') &&
                !m.id.startsWith('btn_') &&
                !m.id.startsWith('toggle_') &&
                !HOST_PLUMBING_TYPES.has(m.moduleType),
        );
        expect(
            unprefixedUserModules.map((m) => `${m.id} (${m.moduleType})`),
        ).toEqual([]);
    });
});
