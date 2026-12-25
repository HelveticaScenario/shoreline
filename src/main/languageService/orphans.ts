import * as fs from 'node:fs';
import * as path from 'node:path';
import { SESSION_DIR_PREFIX } from '../../shared/languageTooling';

export function killProcess(pid: number): void {
    try {
        process.kill(pid, 'SIGKILL');
    } catch {
        // Already exited.
    }
}

/**
 * Deletes a server's session folder before the app quits, which the server may
 * not live to do. The next server deletes the folders that remain.
 */
export function deleteSessionDir(dir: string | null): void {
    if (!dir || !path.basename(dir).startsWith(SESSION_DIR_PREFIX)) {
        return;
    }
    try {
        fs.rmSync(dir, { force: true, recursive: true });
    } catch {
        // Windows refuses while the killed type checker still holds it.
    }
}
