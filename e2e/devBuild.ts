/** The dev build in `.vite/build` that the tests launch. */

import * as fs from 'fs';
import * as path from 'path';

const buildDir = path.resolve(__dirname, '..', '.vite', 'build');

/**
 * The port in the renderer URL that electron-forge wrote into the main bundle,
 * or null when `.vite/build` holds no dev build. It is 5173, or a later one
 * when another dev server held that.
 */
export function rendererPort(dir = buildDir): number | null {
    for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
        if (/\.c?js$/.test(name)) {
            const text = fs.readFileSync(path.join(dir, name), 'utf8');
            const url = /loadURL\(["']http:\/\/localhost:(\d+)/.exec(text);
            if (url) {
                return Number(url[1]);
            }
        }
    }
    return null;
}

/** Playwright's global setup: stops a run that has no build to test. */
export default function requireDevBuild(): void {
    if (rendererPort() === null) {
        throw new Error(
            'There is no dev build in .vite/build. Run `pnpm start` once.',
        );
    }
}
