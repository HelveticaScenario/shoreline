import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { ForgeConfig } from '@electron-forge/shared-types';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';

// A computed path, since the file is outside the folder this project compiles.
const { default: config } = (await import(
    path.resolve(import.meta.dirname, '../../../forge.config.ts')
)) as { default: ForgeConfig };

const ARCH = 'x64';
const PLATFORMS = ['darwin', 'linux', 'win32'];

describe('packaging the type checker', () => {
    let dir: string;

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'packaging-test-'));
    });
    afterEach(() => fs.rmSync(dir, { recursive: true }));

    const resources = (platform: string) =>
        platform === 'darwin'
            ? path.join(dir, 'Any Name.app', 'Contents', 'Resources')
            : path.join(dir, 'resources');

    const packageDir = (platform: string, arch = ARCH) =>
        path.join(
            resources(platform),
            'app.asar.unpacked/node_modules/@typescript',
            `typescript-${platform}-${arch}`,
            'lib',
        );

    const postPackage = (platform: string) =>
        config.hooks!.postPackage!(
            config as never,
            {
                arch: ARCH,
                outputPaths: [dir],
                platform,
                spinner: undefined as never,
            } as never,
        );

    test('a build for a target whose tsc is not installed fails', async () => {
        await expect(
            config.hooks!.packageAfterCopy!(
                config as never,
                dir,
                '0.0.0',
                'linux',
                'no-such-arch' as never,
            ),
        ).rejects.toThrow(/typescript-linux-no-such-arch.* is not installed/);
        expect(fs.readdirSync(dir)).toEqual([]);
    });

    test.each(PLATFORMS)('a packaged %s app without tsc fails', async (p) => {
        fs.mkdirSync(resources(p), { recursive: true });
        await expect(postPackage(p)).rejects.toThrow(/has no .*tsc/);
        fs.mkdirSync(packageDir(p), { recursive: true });
        await expect(postPackage(p)).rejects.toThrow(/has no .*tsc/);
    });

    test.each(PLATFORMS)("a %s app with another CPU's tsc fails", async (p) => {
        const lib = packageDir(p, 'arm64');
        fs.mkdirSync(lib, { recursive: true });
        fs.writeFileSync(path.join(lib, p === 'win32' ? 'tsc.exe' : 'tsc'), '');
        await expect(postPackage(p)).rejects.toThrow(/has no .*-x64/);
    });

    test.each(['linux', 'win32'])('a %s app with tsc passes', async (p) => {
        fs.mkdirSync(packageDir(p), { recursive: true });
        const name = p === 'win32' ? 'tsc.exe' : 'tsc';
        fs.writeFileSync(path.join(packageDir(p), name), '');
        await postPackage(p);
    });

    test.runIf(process.platform === 'darwin')(
        'a macOS app whose tsc is not signed fails',
        async () => {
            fs.mkdirSync(packageDir('darwin'), { recursive: true });
            fs.writeFileSync(path.join(packageDir('darwin'), 'tsc'), '');
            await expect(postPackage('darwin')).rejects.toThrow(/codesign/);
        },
    );
});
