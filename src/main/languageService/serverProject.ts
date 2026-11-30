/**
 * The project the TypeScript 7 language server reads patches in, and the
 * server itself. Buffers are virtual `.sl` documents in the project's
 * `buffers` directory, which a content mapper turns into TypeScript (see
 * slContentMapper); the project holds only the DSL's declarations beside them.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { PATCH_COMPILER_OPTIONS } from '../../shared/dsl/compilerOptions';

const MAPPER_PACKAGE = 'shoreline-content-mapper';

/** The language server's binary, in the nearest `node_modules` above `from`. */
export function serverExecutable(from: string): string {
    const name = process.platform === 'win32' ? 'tsc.exe' : 'tsc';
    const relative = path.join(
        'node_modules',
        '@typescript',
        `typescript-${process.platform}-${process.arch}`,
        'lib',
        name,
    );
    for (let dir = from; ; dir = path.dirname(dir)) {
        const candidate = path.join(dir, relative);
        if (fs.existsSync(candidate)) {
            // Packaged, the binary sits outside the archive, where it can run.
            return candidate.replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked');
        }
        if (dir === path.dirname(dir)) {
            throw new Error(
                `TypeScript language server not found: ${relative}`,
            );
        }
    }
}

export interface ProjectOptions {
    /** The DSL's TypeScript declarations. */
    libSource: string;
    /** The command the server starts the content mapper with. */
    mapperExec: readonly string[];
    /** The app's version, which the mapper package carries. */
    version: string;
}

/** Writes the project into `root`: its config, declarations and mapper. */
export function writeProject(
    root: string,
    { libSource, mapperExec, version }: ProjectOptions,
): void {
    const mapperDir = path.join(root, 'node_modules', MAPPER_PACKAGE);
    fs.mkdirSync(mapperDir, { recursive: true });
    fs.mkdirSync(path.join(root, 'buffers'), { recursive: true });
    fs.writeFileSync(path.join(root, 'dsl-lib.d.ts'), libSource);
    fs.writeFileSync(
        path.join(root, 'tsconfig.json'),
        JSON.stringify(
            {
                compilerOptions: PATCH_COMPILER_OPTIONS,
                contentMappers: [
                    { extensions: ['.sl'], package: MAPPER_PACKAGE },
                ],
                include: ['dsl-lib.d.ts', 'buffers/*.sl'],
            },
            null,
            2,
        ),
    );
    fs.writeFileSync(
        path.join(mapperDir, 'package.json'),
        JSON.stringify({
            name: MAPPER_PACKAGE,
            typescript: { contentMapper: { exec: mapperExec } },
            version,
        }),
    );
}
