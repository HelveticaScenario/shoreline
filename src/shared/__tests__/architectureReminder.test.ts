import { execFileSync, spawnSync } from 'node:child_process';
import {
    mkdirSync,
    mkdtempSync,
    rmSync,
    utimesSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const SCRIPTS = path.resolve(
    import.meta.dirname,
    '../../../scripts/architecture',
);

let dir: string;
let repo: string;

/** The environment without the variables a git hook sets for its own repo. */
const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')),
);

function git(...args: string[]): string {
    return execFileSync(
        'git',
        ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args],
        { cwd: repo, encoding: 'utf8', env },
    ).trim();
}

function write(file: string, text = `${file}\n`): void {
    const target = path.join(repo, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, text);
}

function writeHourAgo(file: string, text: string): void {
    write(file, text);
    const hourAgo = new Date(Date.now() - 3_600_000);
    utimesSync(path.join(repo, file), hourAgo, hourAgo);
}

function commitAll(): string {
    git('add', '.');
    git('commit', '-q', '-m', 'change');
    return git('rev-parse', 'HEAD');
}

function checkPr(body = '') {
    return spawnSync('node', [path.join(SCRIPTS, 'check-pr.mjs')], {
        cwd: repo,
        encoding: 'utf8',
        env: {
            ...env,
            BASE_SHA: git('rev-parse', 'origin/master'),
            HEAD_SHA: git('rev-parse', 'HEAD'),
            PR_BODY: body,
        },
    });
}

/** What the hook asks the agent to do, or null when it lets it finish. */
function stop(): string | null {
    const { status, stderr, stdout } = spawnSync(
        'node',
        [path.join(SCRIPTS, 'stop-hook.mjs')],
        {
            cwd: repo,
            encoding: 'utf8',
            env: { ...env, TMPDIR: dir, TEMP: dir, TMP: dir },
            input: JSON.stringify({
                cwd: repo,
                session_id: 'session',
                transcript_path: path.join(dir, 'transcript.jsonl'),
            }),
        },
    );
    expect(status, stderr).toBe(0);
    return stdout === '' ? null : JSON.parse(stdout).reason;
}

beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'architecture-'));
    repo = path.join(dir, 'repo');
    mkdirSync(repo);
    git('init', '-q');
    // Signing can wait on a prompt that no one answers.
    git('config', 'commit.gpgsign', 'false');
    write('ARCHITECTURE.md');
    write('src/app/ARCHITECTURE.md', '**Covers:** `src/app/`, `src/run.ts`\n');
    write('src/app/video/ARCHITECTURE.md', '**Covers:** `src/app/video/`\n');
    write('src/app/a.ts');
    write('src/app/video/v.ts');
    write('src/run.ts');
    write('src/other.ts');
    git('update-ref', 'refs/remotes/origin/master', commitAll());
    writeFileSync(path.join(dir, 'transcript.jsonl'), '');
});

afterEach(() => {
    rmSync(dir, { force: true, recursive: true });
});

describe('the PR check', () => {
    it('fails when covered code changes and its page does not', () => {
        write('src/run.ts', 'changed');
        commitAll();
        const { status, stderr } = checkPr('Some other text');
        expect(status).toBe(1);
        expect(stderr).toContain('src/app/ARCHITECTURE.md (src/run.ts)');
    });

    it('names only the page closest to a file', () => {
        write('src/app/video/v.ts', 'changed');
        commitAll();
        const { stderr } = checkPr();
        expect(stderr).toContain('- src/app/video/ARCHITECTURE.md');
        expect(stderr).not.toContain('- src/app/ARCHITECTURE.md');
    });

    it('passes when the page changes too', () => {
        write('src/app/a.ts', 'changed');
        write('src/app/ARCHITECTURE.md', '**Covers:** `src/app/`\nchanged\n');
        commitAll();
        expect(checkPr().status).toBe(0);
    });

    it('passes when the description says why no page changes', () => {
        write('src/app/a.ts', 'changed');
        commitAll();
        expect(
            checkPr('Text\r\n\r\n**Architecture:** no update needed, styling')
                .status,
        ).toBe(0);
    });

    it('needs a reason it can see', () => {
        write('src/app/a.ts', 'changed');
        commitAll();
        expect(checkPr('Architecture:\r\n\r\nMore text').status).toBe(1);
        expect(checkPr('<!--\nArchitecture: reason\n-->').status).toBe(1);
    });

    it('counts a file that is moved away or deleted', () => {
        git('mv', 'src/app/a.ts', 'src/b.ts');
        commitAll();
        expect(checkPr().status).toBe(1);
    });

    it('ignores tests, docs and code no page covers', () => {
        write('src/other.ts', 'changed');
        write('src/app/__tests__/helper.ts');
        write('src/app/a.test.ts');
        write('src/app/README.md');
        commitAll();
        expect(checkPr().status).toBe(0);
    });
});

describe('the Stop hook', () => {
    it('asks once about each page whose code the session changed', () => {
        write('src/app/a.ts', 'changed');
        expect(stop()).toContain('- src/app/ARCHITECTURE.md (src/app/a.ts)');
        expect(stop()).toBeNull();
        write('src/app/video/new.ts');
        commitAll();
        expect(stop()).toContain('- src/app/video/ARCHITECTURE.md');
    });

    it('lets the agent finish when nothing covered changed', () => {
        write('src/other.ts', 'changed');
        expect(stop()).toBeNull();
    });

    it('ignores changes from before the session', () => {
        writeHourAgo('src/app/a.ts', 'changed');
        expect(stop()).toBeNull();
    });

    it('asks about a page the branch changed before the session', () => {
        writeHourAgo(
            'src/app/ARCHITECTURE.md',
            '**Covers:** `src/app/`\nnew\n',
        );
        commitAll();
        write('src/app/a.ts', 'changed');
        expect(stop()).toContain('- src/app/ARCHITECTURE.md');
    });

    it('lets the agent finish once the session changed the page', () => {
        write('src/app/a.ts', 'changed');
        write('src/app/ARCHITECTURE.md', '**Covers:** `src/app/`\nnew\n');
        expect(stop()).toBeNull();
    });
});
