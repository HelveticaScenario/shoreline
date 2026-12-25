import { afterAll, beforeAll } from 'vitest';
import { createLspTestClient, type LspTestClient } from './lspTestHarness';

/** The client that the tests of a file share. */
export let client: LspTestClient;

/** Starts `client` before the tests of a file, and stops it after them. */
export function startClient(): void {
    beforeAll(async () => {
        client = await createLspTestClient();
    }, 60_000);
    afterAll(() => client.dispose());
}
