/**
 * Every example in the guide checks without an error, as the editor shows it.
 * generatedExampleValidity.test.ts runs them.
 */
import { afterAll, beforeAll, expect, test } from 'vitest';
import { GUIDE_SOURCES } from '../../../renderer/docs/guide/guideSources';
import { isImplicitAnyError } from '../../../shared/dsl/compilerOptions';
import { startServer, type TestServer } from './languageServerHarness';

const FENCE = /```(?:js|javascript|ts|typescript)?[ \t]*\r?\n([\s\S]*?)```/g;

const examples = Object.entries(GUIDE_SOURCES).flatMap(([chapter, source]) =>
    [...source.matchAll(FENCE)].map((fence) => ({ chapter, code: fence[1] })),
);

let server: TestServer;
beforeAll(async () => {
    server = await startServer();
}, 60_000);
afterAll(() => server.close());

test.each(examples)('$chapter: $code', async ({ code }) => {
    const uri = await server.open(code);
    const errors = (await server.diagnostics(uri))
        .filter((d) => d.severity === 1 && !isImplicitAnyError(Number(d.code)))
        .map((d) => `${d.range.start.line + 1}: ${d.message}`);
    expect(errors).toEqual([]);
});
