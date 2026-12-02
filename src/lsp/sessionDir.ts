import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { SHORELINE_PRELUDE_DTS } from '@shoreline/lang';
import type { DocsIndex } from '../shared/dsl/docsIndex';

export interface SessionDirPaths {
    root: string;
    rootUri: string;
    libPath: string;
    libUri: string;
    preludePath: string;
    preludeUri: string;
    docsIndexPath: string;
    patchesDir: string;
    patchesUri: string;
    docsDir: string;
    docsUri: string;
}

const SHARED_COMPILER_OPTIONS = {
    allowUnusedLabels: true,
    erasableSyntaxOnly: true,
    lib: ['esnext'],
    module: 'esnext',
    moduleDetection: 'force',
    moduleResolution: 'bundler',
    noEmit: true,
    // Enabled so empty arrays (`const seqs = []`) evolve their element type;
    // TS7005..7057 implicit-any diagnostics are filtered in `trackSemantics.ts`.
    noImplicitAny: true,
    skipLibCheck: true,
    strict: false,
    target: 'es2020',
    types: [],
};

function atomicWriteFile(filePath: string, content: string): void {
    const dir = path.dirname(filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, content, 'utf8');
    fs.renameSync(tmp, filePath);
}

/**
 * Manages the isolated temporary session directory for `tsc --lsp`:
 *   `<root>/shoreline.d.ts`
 *   `<root>/prelude.d.ts`
 *   `<root>/docs-index.json`
 *   `<root>/patches/tsconfig.json`
 *   `<root>/docs/tsconfig.json`
 *
 * Open patches and docs examples live strictly in `tsc --lsp`'s in-memory
 * `OverlayFS` under `<root>/patches/<id>.ts` and `<root>/docs/<id>.ts`.
 */
export class SessionDirectory {
    readonly paths: SessionDirPaths;

    constructor(baseDir?: string) {
        const rawRoot =
            baseDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'shoreline-lsp-'));
        fs.mkdirSync(rawRoot, { recursive: true });
        const root = fs.realpathSync(rawRoot);
        const patchesDir = path.join(root, 'patches');
        const docsDir = path.join(root, 'docs');
        fs.mkdirSync(patchesDir, { recursive: true });
        fs.mkdirSync(docsDir, { recursive: true });

        const libPath = path.join(root, 'shoreline.d.ts');
        const preludePath = path.join(root, 'prelude.d.ts');
        const docsIndexPath = path.join(root, 'docs-index.json');

        this.paths = {
            docsDir,
            docsIndexPath,
            docsUri: pathToFileURL(docsDir).toString(),
            libPath,
            libUri: pathToFileURL(libPath).toString(),
            patchesDir,
            patchesUri: pathToFileURL(patchesDir).toString(),
            preludePath,
            preludeUri: pathToFileURL(preludePath).toString(),
            root,
            rootUri: pathToFileURL(root).toString(),
        };

        this.writeConfigs();
        atomicWriteFile(this.paths.preludePath, SHORELINE_PRELUDE_DTS);
        if (!fs.existsSync(this.paths.libPath)) {
            atomicWriteFile(this.paths.libPath, 'export {};\n');
        }
    }

    private writeConfigs(): void {
        const tsconfig = JSON.stringify(
            {
                compilerOptions: SHARED_COMPILER_OPTIONS,
                include: ['../shoreline.d.ts', '../prelude.d.ts', './**/*.ts'],
            },
            null,
            2,
        );
        atomicWriteFile(
            path.join(this.paths.patchesDir, 'tsconfig.json'),
            tsconfig,
        );
        atomicWriteFile(
            path.join(this.paths.docsDir, 'tsconfig.json'),
            tsconfig,
        );
    }

    updateDeclarations(libSource: string, docsIndex?: DocsIndex): void {
        atomicWriteFile(this.paths.libPath, libSource);
        if (docsIndex) {
            atomicWriteFile(
                this.paths.docsIndexPath,
                JSON.stringify(docsIndex),
            );
        }
    }

    virtualPatchUri(id: string): string {
        return pathToFileURL(
            path.join(this.paths.patchesDir, `${id}.ts`),
        ).toString();
    }

    virtualDocUri(id: string): string {
        return pathToFileURL(
            path.join(this.paths.docsDir, `${id}.ts`),
        ).toString();
    }

    cleanup(): void {
        try {
            fs.rmSync(this.paths.root, { force: true, recursive: true });
        } catch {
            // Best-effort temp dir cleanup on exit.
        }
    }
}
