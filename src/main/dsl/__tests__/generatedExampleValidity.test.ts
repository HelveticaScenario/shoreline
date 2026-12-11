/**
 * Every documented code example evaluates to a valid patch: it runs through
 * `runPatch` without error and gives a graph that passes the
 * engine's own `validatePatchGraph`. A failure here means an example a user
 * could copy out of the app does not work. Fix it at its source.
 * docsExamples.test.ts checks the types of the same examples.
 */

import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseSyx, validatePatchGraph } from '@modular/core';
import type { AssetLoaders } from '../assetParams';
import type { DSLExecutionOptions } from '../executor';
import { loadWav, runPatch } from './runPatch';
import { PATCH_EXAMPLES } from './patchExamples';

// Examples run with stub audio files and the bundled DX7 voices.

const stubLoadMediaAudio: AssetLoaders['mediaAudio'] = (path) => ({
    ...loadWav(`media:${path}`),
    bitDepth: 32,
});

const stubLoadDrawing: AssetLoaders['drawing'] = (path) => ({
    mtime: 0,
    path,
});

/** Reads the bundled `.syx` files, which is all examples play. */
const loadBuiltinSyx: AssetLoaders['syx'] = (path) =>
    parseSyx(readFileSync(join(__dirname, '../../../../assets', path)));

const EXECUTION_OPTIONS: DSLExecutionOptions = {
    loaders: {
        drawing: stubLoadDrawing,
        mediaAudio: stubLoadMediaAudio,
        syx: loadBuiltinSyx,
        wav: loadWav,
    },
    sampleRate: 48_000,
    workspaceRoot: '/workspace',
};

describe('every code example evaluates to a valid patch', () => {
    test('the examples are found', () => {
        expect(PATCH_EXAMPLES.length).toBeGreaterThan(500);
    });

    test.each(PATCH_EXAMPLES)('$title', ({ code }) => {
        let result: ReturnType<typeof runPatch>;
        try {
            result = runPatch(code, EXECUTION_OPTIONS);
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
    });
});
