import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { resolveTscExecutable } from '../../../lsp/tscExecutable';

const COMPILER_OPTIONS = {
    lib: ['esnext'],
    noEmit: true,
    noImplicitAny: false,
    skipLibCheck: false,
    strict: true,
    target: 'esnext',
    types: [],
};

/** The errors TypeScript 7 finds in `libSource` itself. */
export function libErrors(libSource: string): string[] {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-lib-'));
    try {
        fs.writeFileSync(path.join(dir, 'shoreline.d.ts'), libSource);
        fs.writeFileSync(
            path.join(dir, 'tsconfig.json'),
            JSON.stringify({
                compilerOptions: COMPILER_OPTIONS,
                files: ['shoreline.d.ts'],
            }),
        );
        const { error, status, stderr, stdout } = spawnSync(
            resolveTscExecutable(),
            ['--pretty', 'false', '-p', dir],
            { cwd: dir, encoding: 'utf8' },
        );
        if (error) {
            throw error;
        }
        const errors = stdout.split('\n').filter(Boolean);
        if (status !== 0 && errors.length === 0) {
            throw new Error(`tsc stopped with status ${status}: ${stderr}`);
        }
        return errors;
    } finally {
        fs.rmSync(dir, { force: true, recursive: true });
    }
}
