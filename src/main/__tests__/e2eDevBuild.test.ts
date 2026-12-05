import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const ROOT = path.resolve(import.meta.dirname, '../../..');

// Computed paths, since the files are outside the folder this project compiles.
const { rendererPort } = (await import(path.join(ROOT, 'e2e/devBuild.ts'))) as {
    rendererPort: (dir: string) => number | null;
};

describe('the renderer port in a build', () => {
    let dir: string;

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-build-test-'));
    });
    afterEach(() => fs.rmSync(dir, { recursive: true }));

    test('is the one its main bundle loads the window from', () => {
        fs.writeFileSync(path.join(dir, 'main.cjs'), 'require("./app.js")');
        fs.writeFileSync(
            path.join(dir, 'app.js'),
            'win.loadURL("http://localhost:5174")',
        );
        expect(rendererPort(dir)).toBe(5174);
    });

    test('is none when there is no build, or a packaged one', () => {
        expect(rendererPort(path.join(dir, 'missing'))).toBeNull();
        fs.writeFileSync(path.join(dir, 'main.cjs'), 'win.loadFile(page)');
        expect(rendererPort(dir)).toBeNull();
    });
});

describe('with no build', () => {
    beforeEach(() => {
        vi.resetModules();
        vi.doMock('fs', async (load) => ({
            ...(await load<typeof fs>()),
            existsSync: () => false,
        }));
    });
    afterEach(() => {
        vi.doUnmock('fs');
        vi.resetModules();
    });

    test('the Playwright config loads and serves no renderer', async () => {
        const { default: config } = (await import(
            path.join(ROOT, 'playwright.config.ts')
        )) as { default: { webServer?: unknown } };
        expect(config.webServer).toBeUndefined();
    });

    test("the config's global setup stops a test run", async () => {
        const { default: config } = (await import(
            path.join(ROOT, 'playwright.config.ts')
        )) as { default: { globalSetup: string } };
        const { default: setup } = (await import(
            path.join(ROOT, config.globalSetup)
        )) as { default: () => void };
        expect(setup).toThrow('Run `pnpm start` once');
    });
});
