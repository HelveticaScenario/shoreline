import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileNameToDocumentURI } from 'typescript-7/async';
import { SHORELINE_PRELUDE_DTS, type PatchDialect } from '@shoreline/lang';
import { SESSION_DIR_PREFIX } from '../shared/languageTooling';

export interface SessionDirPaths {
    root: string;
    rootUri: string;
    libPath: string;
    libUri: string;
    preludePath: string;
    patchesDir: string;
}

/** The declaration file path. */
export function libPathFor(
    paths: SessionDirPaths,
    _dialect?: PatchDialect,
): string {
    return paths.libPath;
}

const SHARED_COMPILER_OPTIONS = {
    allowUnusedLabels: true,
    erasableSyntaxOnly: false,
    lib: ['esnext'],
    module: 'esnext',
    moduleDetection: 'force',
    moduleResolution: 'bundler',
    noEmit: true,
    // Enabled so empty arrays (`const seqs = []`) evolve their element type;
    // `tscDiagnostics.ts` drops the implicit-any errors this reports.
    noImplicitAny: true,
    skipLibCheck: true,
    strict: false,
    target: 'es2020',
    types: [],
};

/** The URI tsc gives `file` in its answers. */
function tscUri(file: string): string {
    return fileNameToDocumentURI(file.replaceAll(path.sep, '/'));
}

function atomicWriteFile(filePath: string, content: string): void {
    const dir = path.dirname(filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, content, 'utf8');
    fs.renameSync(tmp, filePath);
}

function isRunning(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch (err) {
        return (err as NodeJS.ErrnoException).code === 'EPERM';
    }
}

/** Deletes the session directories in `parent` whose server is gone. */
function sweepDeadSessions(parent: string): void {
    for (const name of fs.readdirSync(parent)) {
        const owner = name.startsWith(SESSION_DIR_PREFIX)
            ? /^(\d+)-/.exec(name.slice(SESSION_DIR_PREFIX.length))?.[1]
            : undefined;
        if (owner === undefined || isRunning(Number(owner))) {
            continue;
        }
        try {
            fs.rmSync(path.join(parent, name), {
                force: true,
                recursive: true,
            });
        } catch {
            // Another user's, or still held open.
        }
    }
}

/** A new directory named after this process, so that a sweep can tell. */
function createSessionRoot(parent: string): string {
    sweepDeadSessions(parent);
    return fs.mkdtempSync(
        path.join(parent, `${SESSION_DIR_PREFIX}${process.pid}-`),
    );
}

/**
 * Manages the isolated temporary session directory for `tsc --lsp`:
 *   `<root>/shoreline.d.ts`
 *   `<root>/prelude.d.ts`
 *   `<root>/patches/tsconfig.json`
 *
 * Open patches live strictly in `tsc --lsp`'s in-memory `OverlayFS` under
 * `<root>/patches/<id>.ts`.
 */
export class SessionDirectory {
    readonly paths: SessionDirPaths;
    private libSource = 'export {};\n';
    private removed = false;

    /** `baseDir` is the directory to use, by default a new one in `tempDir`. */
    constructor(baseDir?: string, tempDir: string = os.tmpdir()) {
        const rawRoot = baseDir ?? createSessionRoot(tempDir);
        fs.mkdirSync(rawRoot, { recursive: true });
        const root = fs.realpathSync(rawRoot);
        const patchesDir = path.join(root, 'patches');

        const libPath = path.join(root, 'shoreline.d.ts');
        const preludePath = path.join(root, 'prelude.d.ts');

        this.paths = {
            libPath,
            libUri: tscUri(libPath),
            patchesDir,
            preludePath,
            root,
            rootUri: tscUri(root),
        };

        if (fs.existsSync(libPath)) {
            this.libSource = fs.readFileSync(libPath, 'utf8');
        }
        this.restore();
    }

    /**
     * Puts the files tsc reads in place. The system may delete old temporary
     * files while the app is open, and tsc cannot start without its folder.
     */
    restore(): void {
        if (this.removed) {
            return;
        }
        const { paths } = this;
        atomicWriteFile(
            path.join(paths.patchesDir, 'tsconfig.json'),
            JSON.stringify(
                {
                    compilerOptions: SHARED_COMPILER_OPTIONS,
                    include: [
                        '../shoreline.d.ts',
                        '../prelude.d.ts',
                        './**/*.ts',
                    ],
                },
                null,
                2,
            ),
        );
        atomicWriteFile(paths.preludePath, SHORELINE_PRELUDE_DTS);
        if (!fs.existsSync(paths.libPath)) {
            atomicWriteFile(paths.libPath, this.libSource);
        }
    }

    updateDeclarations(libSource: string): void {
        this.libSource = libSource;
        if (this.removed) {
            return;
        }
        atomicWriteFile(this.paths.libPath, this.libSource);
    }

    /** The URI of the file tsc has open for a patch. */
    virtualUri(id: string, _dialect?: PatchDialect): string {
        return tscUri(path.join(this.paths.patchesDir, `${id}.ts`));
    }

    /** Deletes the directory for good: nothing is written to it after. */
    cleanup(): void {
        this.removed = true;
        try {
            fs.rmSync(this.paths.root, { force: true, recursive: true });
        } catch {
            // Best-effort temp dir cleanup on exit.
        }
    }
}
