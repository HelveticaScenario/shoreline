import { vi } from 'vitest';
import { buildPatchDocumentTree, parseShoreline } from '@shoreline/lang';
import type { SubmittedRun } from '../committedSlots';
import { SlotRegistry } from '../dsl/slotRegistry';

/** A run of `source` the engine took, playing `execution`. */
export function submittedRun(source: string, execution: object = {}) {
    const tree = buildPatchDocumentTree(
        parseShoreline(source, { recover: true }),
    );
    const plan = new SlotRegistry().planMerge(tree);
    return {
        moduleIdRemap: {},
        sub: {
            diff: plan.diff,
            execution: { sourceLocationMap: new Map(), ...execution },
            plan,
            remapForEditor: vi.fn(),
            status: 'ok',
            tree,
        },
    } as unknown as SubmittedRun;
}
