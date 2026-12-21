import type { ForgeConfig } from '@electron-forge/shared-types';
import { MakerSquirrel } from '@electron-forge/maker-squirrel';
import { MakerZIP } from '@electron-forge/maker-zip';
import { MakerDeb } from '@electron-forge/maker-deb';
import { MakerRpm } from '@electron-forge/maker-rpm';
import { PublisherGitHub } from '@electron-forge/publisher-github';
import { AutoUnpackNativesPlugin } from '@electron-forge/plugin-auto-unpack-natives';
import { VitePlugin } from '@electron-forge/plugin-vite';
import { FusesPlugin } from '@electron-forge/plugin-fuses';
import { FuseV1Options, FuseVersion } from '@electron/fuses';
import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';
import packageJson from './package.json' with { type: 'json' };
import { setMachoUuid } from './scripts/release/machoUuid.mjs';

const { productName } = packageJson;

/**
 * The canary's icon, without its extension. A canary build is the one
 * `scripts/release/prepare.mjs --canary` gave a canary version.
 */
const CANARY_ICON = packageJson.version.includes('-canary')
    ? path.resolve('assets', 'icons', 'canary')
    : undefined;
const LINUX_ICON = CANARY_ICON && { icon: `${CANARY_ICON}.png` };

// if (process.env.APPLE_ID && process.env.APPLE_PASSWORD && process.env.APPLE_TEAM_ID) {

/** The TypeScript 7 package for a platform, from the app's folder. */
function tscPackageDir(platform: string, arch: string): string {
    return path.join(
        'node_modules',
        '@typescript',
        `typescript-${platform}-${arch}`,
    );
}

/** The path of `tsc` inside a TypeScript 7 platform package. */
function tscBinary(platform: string): string {
    return path.join('lib', platform === 'win32' ? 'tsc.exe' : 'tsc');
}

/**
 * Copies the target platform's `tsc` and its type libraries into the packaged
 * app, where `unpackDir` keeps them outside the archive. Throws when they are
 * not installed, since patches cannot be checked without them.
 */
function copyTypeScript(
    buildPath: string,
    platform: string,
    arch: string,
): void {
    const tscDir = tscPackageDir(platform, arch);
    const source = path.join(__dirname, tscDir);
    if (!fs.existsSync(path.join(source, tscBinary(platform)))) {
        throw new Error(
            `[forge] ${path.join(tscDir, tscBinary(platform))} is not installed. Run \`pnpm install\` on ${platform} ${arch} before packaging.`,
        );
    }
    fs.cpSync(source, path.join(buildPath, tscDir), {
        dereference: true,
        recursive: true,
    });
}

/**
 * Copies external Node packages (such as `hyperswarm` and its native prebuild
 * dependencies) and their transitive dependency closure into `buildPath`.
 *
 * Filters `prebuilds/` directories to keep ONLY the target `${platform}-${arch}`
 * `.node` binaries — stripping foreign-OS binaries and unused `.bare` Mach-O
 * libraries that break macOS codesigning/notarization.
 */
function copyExternalNodeDeps(
    buildPath: string,
    roots: readonly string[],
    platform: string,
    arch: string,
): void {
    const nodeModulesRoot = path.join(__dirname, 'node_modules');
    const targetPrebuildDirs = new Set(
        platform === 'darwin' && arch === 'universal'
            ? ['darwin-arm64', 'darwin-x64']
            : [`${platform}-${arch}`],
    );
    const seen = new Set<string>();
    const queue = [...roots];

    const copyPackageDir = (src: string, dest: string) => {
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.cpSync(src, dest, {
            dereference: true,
            filter: (entryPath) => {
                const rel = path.relative(src, entryPath);
                if (!rel) {
                    return true;
                }
                const parts = rel.split(path.sep);
                const prebuildIdx = parts.indexOf('prebuilds');
                if (prebuildIdx !== -1) {
                    if (parts.length === prebuildIdx + 1) {
                        return true;
                    }
                    if (!targetPrebuildDirs.has(parts[prebuildIdx + 1])) {
                        return false;
                    }
                    if (
                        parts.length > prebuildIdx + 2 &&
                        entryPath.endsWith('.bare')
                    ) {
                        return false;
                    }
                }
                return true;
            },
            recursive: true,
        });
    };

    const collectDeps = (pkgDir: string) => {
        const pkgJsonPath = path.join(pkgDir, 'package.json');
        if (!fs.existsSync(pkgJsonPath)) {
            return;
        }
        try {
            const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8')) as {
                dependencies?: Record<string, string>;
                optionalDependencies?: Record<string, string>;
            };
            for (const dep of [
                ...Object.keys(pkg.dependencies ?? {}),
                ...Object.keys(pkg.optionalDependencies ?? {}),
            ]) {
                if (!seen.has(dep)) {
                    queue.push(dep);
                }
            }
        } catch {
            // Ignore malformed package.json in transitive deps.
        }
    };

    while (queue.length > 0) {
        const pkgName = queue.shift()!;
        if (seen.has(pkgName)) {
            continue;
        }
        seen.add(pkgName);
        const src = path.join(nodeModulesRoot, pkgName);
        if (!fs.existsSync(src)) {
            continue;
        }
        const dest = path.join(buildPath, 'node_modules', pkgName);
        copyPackageDir(src, dest);
        collectDeps(src);
        // Also collect transitive deps of any nested node_modules inside `src`.
        const nestedRoot = path.join(src, 'node_modules');
        if (fs.existsSync(nestedRoot)) {
            for (const entry of fs.readdirSync(nestedRoot)) {
                const nestedPath = path.join(nestedRoot, entry);
                if (
                    entry.startsWith('@') &&
                    fs.statSync(nestedPath).isDirectory()
                ) {
                    for (const sub of fs.readdirSync(nestedPath)) {
                        collectDeps(path.join(nestedPath, sub));
                    }
                } else {
                    collectDeps(nestedPath);
                }
            }
        }
    }
}

/** The resources folder of a packaged app. */
function resourcesDir(outputPath: string, platform: string): string {
    if (platform !== 'darwin') {
        return path.join(outputPath, 'resources');
    }
    const bundle = fs
        .readdirSync(outputPath)
        .find((name) => name.endsWith('.app'));
    if (!bundle) {
        throw new Error(`[forge] no app bundle in ${outputPath}`);
    }
    return path.join(outputPath, bundle, 'Contents', 'Resources');
}

/** Throws when a packaged app's `tsc` is missing or, when signed, invalid. */
function verifyPackagedTsc(
    outputPath: string,
    platform: string,
    arch: string,
    signed: boolean,
): void {
    const tsc = path.join(
        resourcesDir(outputPath, platform),
        'app.asar.unpacked',
        tscPackageDir(platform, arch),
        tscBinary(platform),
    );
    if (!fs.existsSync(tsc)) {
        throw new Error(`[forge] the packaged app has no ${tsc}`);
    }
    if (signed) {
        execFileSync('codesign', ['--verify', '--deep', '--strict', tsc]);
    }
}

const config: ForgeConfig = {
    packagerConfig: {
        asar: {
            // Unpack .node binaries so dlopen/Node addon loader can find them
            // on the filesystem, plus the matching debug-info bundles so
            // std::backtrace can resolve file:line for production panic logs:
            //   - macOS:   `<name>.node.dSYM/...` (lookup by co-location)
            //   - Windows: `<name>.node.pdb`     (lookup by co-location)
            //   - Linux:   embedded in the `.node`, nothing extra to unpack.
            unpack: '**/*.{node,node.pdb,dSYM,dSYM/**}',
            // The TypeScript language server is an executable, which cannot
            // run from inside the archive.
            unpackDir: 'node_modules/@typescript',
        },
        executableName: productName,
        icon: CANARY_ICON,
        // Copied to Resources/builtin, where `builtin/` paths resolve.
        extraResource: ['assets/builtin'],
        extendInfo: {
            NSLocalNetworkUsageDescription: `${productName} uses the local network to sync tempo via Ableton Link and connect peers in multiplayer live sessions.`,
            NSBonjourServices: ['_SessionStatus._tcp'],
            NSCameraUsageDescription: `${productName} shows the camera in video patches that use $v.camera.`,
        },
        osxSign: {
            identity: 'Developer ID Application: Daniel Lewis (HA98TTLCR7)',
            // Fail the build if any file fails to codesign. @electron/packager
            // defaults this to true, which silently downgrades a signing failure
            // to a warning and ships an unsigned app on to notarization, where it
            // surfaces as a confusing "code has no resources" rejection instead of
            // the real codesign error. Fail loudly at the sign step instead.
            continueOnError: false,
            optionsForFile: (filePath: string) => {
                // The headless Syphon helper and its framework need none of the
                // Electron app's entitlements (JIT, unsigned-executable memory,
                // network, audio) — screen capture is a TCC grant, not an
                // entitlement — so sign them least-privilege under the hardened
                // runtime instead of inheriting the app's broad set.
                const isSyphon =
                    filePath.endsWith('/Resources/shoreline-syphon') ||
                    filePath.includes('/Frameworks/Syphon.framework');
                const entitlements = isSyphon
                    ? 'native/syphon-bridge/syphon-entitlements.plist'
                    : 'entitlements.plist';
                return {
                    hardenedRuntime: true,
                    entitlements,
                    signatureFlags: 'library',
                };
            },
        },

        // macOS notarization configuration
        // Only runs when environment variables are present (i.e., in CI)
        osxNotarize:
            process.env.APPLE_ID &&
            process.env.APPLE_PASSWORD &&
            process.env.APPLE_TEAM_ID
                ? {
                      appleId: process.env.APPLE_ID,
                      appleIdPassword: process.env.APPLE_PASSWORD,
                      teamId: process.env.APPLE_TEAM_ID,
                  }
                : undefined,
    },
    rebuildConfig: {},
    hooks: {
        // Copy @modular/core workspace package to node_modules before packaging
        // This is needed because workspace packages are symlinks which don't survive packaging
        packageAfterCopy: async (
            _config,
            buildPath,
            _electronVersion,
            platform,
            arch,
        ) => {
            copyTypeScript(buildPath, platform, arch);
            copyExternalNodeDeps(
                buildPath,
                ['hyperswarm', 'protomux', 'protomux-rpc', 'compact-encoding'],
                platform,
                arch,
            );

            const sourceDir = path.join(__dirname, 'crates', 'modular');
            const targetDir = path.join(
                buildPath,
                'node_modules',
                '@modular',
                'core',
            );

            // Ensure target directory exists
            fs.mkdirSync(targetDir, { recursive: true });

            // Files to copy from the native module package
            const filesToCopy = ['index.js', 'index.d.ts', 'package.json'];

            for (const file of filesToCopy) {
                const src = path.join(sourceDir, file);
                const dest = path.join(targetDir, file);
                if (fs.existsSync(src)) {
                    fs.copyFileSync(src, dest);
                }
            }

            // Copy the native .node file for the current platform
            const nodeFiles = fs
                .readdirSync(sourceDir)
                .filter((f) => f.endsWith('.node'));
            for (const nodeFile of nodeFiles) {
                fs.copyFileSync(
                    path.join(sourceDir, nodeFile),
                    path.join(targetDir, nodeFile),
                );
                // Copy the platform-specific debug-info bundle next to the
                // .node so std::backtrace resolves file:line in production
                // panic logs. Bundles are generated by
                // `scripts/copy-debuginfo.mjs` after `napi build`.
                //   - macOS:   <name>.node.dSYM (directory)
                //   - Windows: <name>.node.pdb  (file)
                //   - Linux:   no extra file; DWARF is in the .node already.
                const dsymSrc = path.join(sourceDir, `${nodeFile}.dSYM`);
                if (fs.existsSync(dsymSrc)) {
                    fs.cpSync(
                        dsymSrc,
                        path.join(targetDir, `${nodeFile}.dSYM`),
                        { recursive: true, dereference: true },
                    );
                }
                const pdbSrc = path.join(sourceDir, `${nodeFile}.pdb`);
                if (fs.existsSync(pdbSrc)) {
                    fs.copyFileSync(
                        pdbSrc,
                        path.join(targetDir, `${nodeFile}.pdb`),
                    );
                }
            }

            // buildPath is Contents/Resources/app, and the executable is still
            // named Electron at this hook.
            if (platform === 'darwin') {
                setMachoUuid(
                    path.resolve(buildPath, '../../MacOS/Electron'),
                    productName,
                );
            }

            // macOS: stage the headless Syphon companion into the app bundle.
            // buildPath is Contents/Resources/app, so Contents is two levels up.
            // The helper goes in Contents/Resources (NOT Contents/MacOS): a second
            // Mach-O sitting beside the main executable is treated as bundle code
            // that codesign requires already-signed when it seals the main binary,
            // and @electron/osx-sign signs same-depth files in directory order — so
            // whenever it reached Shoreline before shoreline-syphon the seal failed
            // ("code object is not signed at all"), the failure was swallowed by
            // packager's continueOnError, and notarization then rejected the unsigned
            // app. In Resources the helper is sealed as a resource and signed as its
            // own nested code, with no ordering constraint. @rpath stays
            // @executable_path/../Frameworks, which resolves to Contents/Frameworks
            // from Resources just as it did from MacOS.
            // @electron/osx-sign runs after this hook and signs the helper +
            // Syphon.framework (inside-out, hardened runtime, our Developer ID),
            // so library validation passes without extra entitlements.
            if (platform === 'darwin') {
                const bridgeDist = path.join(
                    __dirname,
                    'native',
                    'syphon-bridge',
                    'dist',
                );
                const helperSrc = path.join(
                    bridgeDist,
                    'MacOS',
                    'shoreline-syphon',
                );
                const frameworkSrc = path.join(
                    bridgeDist,
                    'Frameworks',
                    'Syphon.framework',
                );
                if (fs.existsSync(helperSrc) && fs.existsSync(frameworkSrc)) {
                    const contents = path.resolve(buildPath, '..', '..');
                    const frameworksDir = path.join(contents, 'Frameworks');
                    fs.mkdirSync(frameworksDir, { recursive: true });
                    // ditto preserves the executable bit, symlinks, and the
                    // framework's Versions structure.
                    const helperDest = path.join(
                        contents,
                        'Resources',
                        'shoreline-syphon',
                    );
                    execFileSync('ditto', [helperSrc, helperDest]);
                    execFileSync('ditto', [
                        frameworkSrc,
                        path.join(frameworksDir, 'Syphon.framework'),
                    ]);

                    // Fail loudly if the helper doesn't cover every arch the app
                    // ships; otherwise the missing slice silently fails to exec on
                    // that arch. The main app binary is still named "Electron" at
                    // this hook (renamed to Shoreline later), so derive the target
                    // archs from the `arch` argument instead of reading it. Fix:
                    // build universal (pnpm build-syphon-bridge --require --universal).
                    const requiredArchs =
                        arch === 'universal'
                            ? ['arm64', 'x86_64']
                            : arch === 'x64'
                              ? ['x86_64']
                              : [arch];
                    const helperArchs = execFileSync('lipo', [
                        '-archs',
                        helperDest,
                    ])
                        .toString()
                        .trim()
                        .split(/\s+/);
                    const missing = requiredArchs.filter(
                        (a) => !helperArchs.includes(a),
                    );
                    if (missing.length > 0) {
                        throw new Error(
                            `[forge] Syphon helper is missing arch(es) ${missing.join(', ')} for a ${arch} build (helper=[${helperArchs.join(', ')}]). Rebuild universal: pnpm build-syphon-bridge --require --universal`,
                        );
                    }
                    console.log(
                        '[forge] staged Syphon companion (shoreline-syphon + Syphon.framework)',
                    );
                } else if (process.env.SYPHON_SKIP === '1') {
                    console.warn(
                        '[forge] SYPHON_SKIP=1 — packaging without the Syphon helper.',
                    );
                } else {
                    // Don't silently ship a release whose Syphon menu item is dead.
                    throw new Error(
                        '[forge] native/syphon-bridge/dist not found — run `pnpm build-syphon-bridge` (needs the Xcode Metal Toolchain) before packaging, or set SYPHON_SKIP=1 to ship without Syphon.',
                    );
                }
            }
        },
        postPackage: async (_config, { arch, outputPaths, platform }) => {
            const signed =
                platform === 'darwin' &&
                config.packagerConfig?.osxSign !== undefined;
            for (const outputPath of outputPaths) {
                verifyPackagedTsc(outputPath, platform, arch, signed);
            }
        },
    },
    makers: [
        new MakerSquirrel({
            // Names the install folder and the .nupkg, and takes no spaces.
            name: productName.replaceAll(' ', ''),
            setupIcon: CANARY_ICON && `${CANARY_ICON}.ico`,
        }),
        new MakerZIP({}, ['darwin']),
        // The native module links libpipewire for cpal's PipeWire host, so
        // it does not load without it.
        new MakerRpm({
            options: {
                bin: productName,
                ...LINUX_ICON,
                requires: ['libpipewire-0.3.so.0()(64bit)'],
            },
        }),
        new MakerDeb({
            options: {
                bin: productName,
                ...LINUX_ICON,
                depends: ['libpipewire-0.3-0t64 | libpipewire-0.3-0'],
            },
        }),
    ],
    publishers: [
        new PublisherGitHub({
            repository: {
                owner: 'HelveticaScenario',
                name: 'shoreline',
            },
            prerelease: false,
            // The release workflow creates the draft and publishes it once
            // every platform has uploaded.
            draft: true,
            // A rerun replaces what an earlier run uploaded, so a release never
            // mixes files from two builds (Squirrel's RELEASES names the hash
            // of the .nupkg beside it) or keeps an upload that broke off.
            force: true,
        }),
    ],
    plugins: [
        new AutoUnpackNativesPlugin({}),
        new VitePlugin({
            // `build` can specify multiple entry points for the main process
            build: [
                {
                    entry: 'src/main/main.ts',
                    config: 'vite.main.config.mts',
                    target: 'main',
                },
                {
                    entry: 'src/lsp/entry.ts',
                    config: 'vite.lsp.config.mts',
                    target: 'main',
                },
                {
                    entry: 'src/preload/preload.ts',
                    config: 'vite.preload.config.mts',
                    target: 'preload',
                },
            ],
            renderer: [
                {
                    name: 'main_window',
                    config: 'vite.renderer.config.mts',
                },
            ],
        }),
        // Fuses are used to enable/disable various Electron functionality
        // at package time, before code signing the application
        new FusesPlugin({
            version: FuseVersion.V1,
            [FuseV1Options.RunAsNode]: false,
            [FuseV1Options.EnableCookieEncryption]: true,
            [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
            [FuseV1Options.EnableNodeCliInspectArguments]: false,
            [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
            [FuseV1Options.OnlyLoadAppFromAsar]: true,
        }),
    ],
};

export default config;
