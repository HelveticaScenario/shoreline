import * as fs from 'node:fs';
import * as path from 'node:path';
import { expect, test } from 'vitest';

const SRC = path.resolve(import.meta.dirname, '..');
const ALIASES: Record<string, string> = {
    '@shoreline/lang': path.join(SRC, 'lang/index.ts'),
    '@shoreline/prettier-plugin': path.join(SRC, 'lang/prettierPlugin.ts'),
};
/** An import or re-export that is kept when types are stripped. */
const IMPORT =
    /^(?:import|export)\s+(?!type\b)(?:[^'";]*?\sfrom\s+)?['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]/gm;

function resolve(from: string, specifier: string): string | null {
    const base = specifier.startsWith('.')
        ? path.resolve(path.dirname(from), specifier)
        : ALIASES[specifier];
    if (!base) {
        return null;
    }
    const candidates = ['', '.ts', '.tsx', '/index.ts', '/index.tsx'];
    return (
        candidates
            .map((suffix) => base + suffix)
            .find((file) =>
                fs.statSync(file, { throwIfNoEntry: false })?.isFile(),
            ) ?? null
    );
}

test('the renderer imports no Prettier', () => {
    const entry = path.join(SRC, 'renderer/renderer.tsx');
    const files = new Set([entry]);
    const prettierImports: string[] = [];
    for (const file of files) {
        if (!/\.tsx?$/.test(file)) {
            continue;
        }
        for (const match of fs.readFileSync(file, 'utf8').matchAll(IMPORT)) {
            const specifier = match[1] ?? match[2];
            if (/^prettier(?:\/|$)/.test(specifier)) {
                prettierImports.push(
                    `${path.relative(SRC, file)}: ${specifier}`,
                );
            }
            const found = resolve(file, specifier);
            if (found) {
                files.add(found);
            }
        }
    }
    const reached = [...files].map((file) =>
        path.relative(SRC, file).split(path.sep).join('/'),
    );
    expect(reached).toContain('lang/edits/trackSourceEdit.ts');
    expect(reached).toContain('lang/requote.ts');
    expect(prettierImports).toEqual([]);
});
