import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * The native TypeScript 7 `tsc`: in a packaged app the copy unpacked beside
 * `app.asar`, else the nearest `node_modules` above `from`. The current folder
 * is never searched, so a program in it cannot run in place of ours.
 */
export function resolveTscExecutable(
    from: string = import.meta.dirname,
    resourcesPath: string | undefined = (
        process as unknown as { resourcesPath?: string }
    ).resourcesPath,
): string {
    const exeName = process.platform === 'win32' ? 'tsc.exe' : 'tsc';
    const pkgDir = `@typescript/typescript-${process.platform}-${process.arch}`;
    const rel = path.join('node_modules', pkgDir, 'lib', exeName);

    const dirs: string[] = [];
    if (resourcesPath) {
        dirs.push(path.join(resourcesPath, 'app.asar.unpacked'));
    }
    for (let dir = path.resolve(from); ; dir = path.dirname(dir)) {
        // Programs cannot run from inside the archive.
        if (!dir.split(path.sep).includes('app.asar')) {
            dirs.push(dir);
        }
        if (dir === path.dirname(dir)) {
            break;
        }
    }
    const found = dirs
        .map((dir) => path.join(dir, rel))
        .find((candidate) => fs.existsSync(candidate));
    if (!found) {
        throw new Error(
            `TypeScript 7 native binary not found (${rel}). Ensure ${pkgDir} is installed and unpacked.`,
        );
    }
    return found;
}
