import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
    afterEach,
    beforeEach,
    expect,
    onTestFinished,
    test,
    vi,
} from 'vitest';
import { SessionDirectory } from '../sessionDir';

let tempDir: string;

beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-session-'));
});

afterEach(() => {
    fs.rmSync(tempDir, { force: true, recursive: true });
});

function read(root: string): Record<string, string> {
    const files = fs
        .readdirSync(root, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => path.join(entry.parentPath, entry.name));
    return Object.fromEntries(
        files.map((file) => [
            path.relative(root, file),
            fs.readFileSync(file, 'utf8'),
        ]),
    );
}

test('a new session deletes the folders of servers that are gone', () => {
    const dead = spawnSync(process.execPath, ['-e', '']).pid;
    const keep = [
        `shoreline-lsp-${process.pid}-live`,
        'shoreline-lsp-build-abc',
        `other-${dead}-abc`,
    ];
    for (const name of [...keep, `shoreline-lsp-${dead}-dead`]) {
        fs.mkdirSync(path.join(tempDir, name, 'patches'), { recursive: true });
        fs.writeFileSync(path.join(tempDir, name, 'shoreline.d.ts'), 'x');
    }
    const { paths } = new SessionDirectory(undefined, tempDir);
    expect(fs.readdirSync(tempDir).toSorted()).toEqual(
        [...keep, path.basename(paths.root)].toSorted(),
    );
    expect(path.basename(paths.root)).toMatch(
        new RegExp(`^shoreline-lsp-${process.pid}-`),
    );
});

test('restore puts back every file, with the last declarations', () => {
    const session = new SessionDirectory(undefined, tempDir);
    const { root } = session.paths;
    session.updateDeclarations(
        'declare const a: 1;\n',
        'declare const b: 2;\n',
    );
    const before = read(root);
    expect(Object.keys(before).toSorted()).toEqual([
        path.join('patches-v2', 'tsconfig.json'),
        path.join('patches', 'tsconfig.json'),
        'prelude.d.ts',
        'shoreline-v2.d.ts',
        'shoreline.d.ts',
    ]);
    fs.rmSync(root, { recursive: true });
    session.restore();
    expect(read(root)).toEqual(before);
    for (const file of Object.keys(before)) {
        fs.rmSync(path.join(root, file));
    }
    session.restore();
    expect(read(root)).toEqual(before);
});

test('nothing is written after the folder is deleted', () => {
    const session = new SessionDirectory(undefined, tempDir);
    session.cleanup();
    session.updateDeclarations('declare const a: 1;\n');
    session.restore();
    expect(fs.readdirSync(tempDir)).toEqual([]);
});

test("the folder of another user's server stays", () => {
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => {
        throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' });
    });
    onTestFinished(() => kill.mockRestore());
    const other = path.join(tempDir, 'shoreline-lsp-12345-other');
    fs.mkdirSync(other);
    const { paths } = new SessionDirectory(undefined, tempDir);
    expect(fs.existsSync(paths.root)).toBe(true);
    expect(kill).toHaveBeenCalledWith(12345, 0);
    expect(fs.existsSync(other)).toBe(true);
});

test('a session in a folder that holds declarations keeps them', () => {
    const base = path.join(tempDir, 'kept');
    fs.mkdirSync(base);
    const kept = 'declare const kept: 1;\n';
    fs.writeFileSync(path.join(base, 'shoreline.d.ts'), kept);
    const session = new SessionDirectory(base, tempDir);
    fs.rmSync(session.paths.libPath);
    session.restore();
    expect(fs.readFileSync(session.paths.libPath, 'utf8')).toBe(kept);
});
