import { validatePatchGraph } from '@modular/core';
import schemas from '@modular/core/schemas.json';
import { describe, expect, it } from 'vitest';
import { transpile } from '../../../lsp/__tests__/tscCompiler';
import {
    executeSlotSubprograms,
    type SlotSubprogramTranspiler,
} from '../slotExecutor';
import { SlotRegistry } from '../slotRegistry';

const testTranspiler: SlotSubprogramTranspiler = {
    async transpile(loweredCode: string) {
        const output = transpile(loweredCode);
        return {
            jsCode: output.outputText
                .replace(/(?:^|\n)\/\/# sourceMappingURL=\S*\s*$/, '\n')
                .replace(/^"use strict";/, ''),
            sourceMapText: output.sourceMapText ?? '',
            status: 'ok' as const,
        };
    },
};

const run = (lines: string[], registry: SlotRegistry) =>
    executeSlotSubprograms(
        lines.join('\n'),
        schemas,
        registry,
        testTranspiler,
        {
            executionTimeoutMs: 200,
            sampleRate: 48_000,
            validatePatch: validatePatchGraph,
        },
    );

describe('a slot that never finishes', () => {
    it('becomes a hole while the rest of the patch updates', async () => {
        const registry = new SlotRegistry();
        await run(['bass: $saw("c2")', 'lead: $sine("e4")'], registry);

        const res = await run(
            [
                'bass: $saw("c2")',
                'const spin = (() => { while (true) {} })()',
                'lead: $sine("g4")',
            ],
            registry,
        );

        expect(res.status).toBe('ok');
        if (res.status !== 'ok') return;
        expect(res.diff.holeSlots).toEqual(['const:spin']);
        expect(res.diff.updatedSlots).toEqual(['track:lead']);
        expect(res.slotErrors.map((e) => e.slotId)).toEqual(['const:spin']);
    });
});
