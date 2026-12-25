import { vi } from 'vitest';
import type { SubmittedRun } from '../submittedRuns';

/** A run the engine took, playing `execution`. */
export function submittedRun(execution: object = {}) {
    return {
        executed: {
            execution: { sourceLocationMap: new Map(), ...execution },
            remapForEditor: vi.fn(),
            status: 'ok',
        },
        moduleIdRemap: {},
    } as unknown as SubmittedRun;
}
