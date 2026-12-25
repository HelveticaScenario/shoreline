import { Parser } from 'acorn';
import { vi } from 'vitest';

/**
 * How many tokens every parser reads while `run` runs, strict, loose and
 * Prettier's alike: the work of parsing, which a test can bound exactly.
 */
export async function tokensRead(run: () => unknown): Promise<number> {
    const read = vi.spyOn(
        Parser.prototype as unknown as { nextToken(): void },
        'nextToken',
    );
    try {
        await run();
        return read.mock.calls.length;
    } finally {
        read.mockRestore();
    }
}
