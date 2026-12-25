import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { UserConfig } from 'vite';
import { expect, test } from 'vitest';

const ROOT = path.resolve(import.meta.dirname, '../../..');
const WORKERS = path.join(ROOT, 'src/renderer/monacoWorkers');

/** The packages each Monaco worker entry imports. */
function workerPackages(): string[] {
    return readdirSync(WORKERS).flatMap((file) =>
        [
            ...readFileSync(path.join(WORKERS, file), 'utf8').matchAll(
                /^import\s+(?:[^'"]*from\s+)?['"]([^'".][^'"]*)['"]/gm,
            ),
        ].map((match) => match[1]),
    );
}

// The dev server's startup scan never reaches the workers, so a package only
// they import would be bundled once an editor opens, and the page reloads.
test('the dev server prepares every package a Monaco worker imports', async () => {
    const { default: rendererConfig } = (await import(
        path.join(ROOT, 'vite.renderer.config.mts')
    )) as { default: UserConfig };
    const packages = workerPackages();
    expect(packages.length).toBeGreaterThan(0);
    expect(rendererConfig.optimizeDeps?.include).toEqual(
        expect.arrayContaining(packages),
    );
});
