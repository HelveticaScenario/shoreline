/**
 * The editor runs on one copy of the VS Code API: its packages hold
 * process-wide services, so two versions of them in the lockfile would load
 * two copies. monaco-languageclient asks for a range of them, so a lockfile
 * refresh can split them without any change here.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { expect, test } from 'vitest';

const lockfile = fs.readFileSync(
    path.resolve(__dirname, '../../../pnpm-lock.yaml'),
    'utf8',
);

test('every @codingame package resolves to one version', () => {
    const resolved = [
        ...lockfile.matchAll(
            /^ {2}'?@codingame\/[^@'\n]+@([^'(:]+)(?:\([^'\n]*\))?'?:$/gm,
        ),
    ].map(([, version]) => version);
    expect(resolved.length).toBeGreaterThan(5);
    expect(new Set(resolved).size).toBe(1);
});
