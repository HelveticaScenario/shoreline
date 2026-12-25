import { expect } from 'vitest';
import { parseShoreline, type Program } from '@shoreline/lang';

/** The tree of `source`, which has no mistakes. */
export function strictParse(source: string): Program {
    const { diagnostics, program, recovered } = parseShoreline(source, {
        cache: false,
    });
    expect(diagnostics, source).toEqual([]);
    expect(recovered, source).toBe(false);
    return program;
}
