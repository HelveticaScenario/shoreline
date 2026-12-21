import { validatePatchGraph } from '@modular/core';
import schemas from '@modular/core/schemas.json';
import { describe, expect, it } from 'vitest';
import { slotTranspiler } from '../../../lsp/__tests__/tscCompiler';
import { executeSlotSubprograms } from '../slotExecutor';
import { SlotRegistry } from '../slotRegistry';

const run = (lines: string[], registry: SlotRegistry) =>
    executeSlotSubprograms(
        lines.join('\n'),
        schemas,
        registry,
        slotTranspiler,
        {
            executionTimeoutMs: 200,
            sampleRate: 48_000,
            validatePatch: validatePatchGraph,
        },
    );

describe('a slot that never finishes', () => {
    it('refuses the update and keeps the last good patch committed', async () => {
        const registry = new SlotRegistry();
        await run(['bass: $saw("c2")', 'lead: $sine("e4")'], registry);
        const before = new Map(registry.snapshots);

        const res = await run(
            [
                'bass: $saw("c2")',
                'const spin = (() => { while (true) {} })()',
                'lead: $sine("g4")',
            ],
            registry,
        );

        expect(res.status).toBe('refused');
        if (res.status !== 'refused') return;
        expect(res.errors).toEqual([expect.stringMatching(/timed out/)]);
        expect(registry.snapshots).toEqual(before);
    });
});
