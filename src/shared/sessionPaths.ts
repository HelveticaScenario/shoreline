/**
 * Single source of truth for multiplayer session path & line-ending helpers,
 * shared across Main and Renderer (free of Node.js / Electron dependencies).
 */

const UNTITLED_BUFFER_RE = /^\/?untitled-\d+$|^untitled:\d+$/i;

/** Normalize CRLF and lone CR line endings to LF. */
export function normalizeLf(value: string): string {
    return value.includes('\r') ? value.replace(/\r\n?/g, '\n') : value;
}

/** Whether `id` is an untitled editor buffer id (`untitled-1`, `/untitled-1`, `untitled:1`). */
export function isUntitledBufferId(id: string | null | undefined): boolean {
    return Boolean(id && UNTITLED_BUFFER_RE.test(id));
}

function normalizeSlashesAndDrive(p: string): string {
    const slashed = p.replace(/\\/g, '/');
    return /^\/?[a-zA-Z]:\//.test(slashed)
        ? slashed.replace(
              /^\/?([a-zA-Z]):\//,
              (_, d: string) => `${d.toUpperCase()}:/`,
          )
        : slashed;
}

/**
 * Normalize a workspace-relative path to POSIX form, rejecting empty paths,
 * traversal (`..`), drive prefixes, NUL bytes, and hidden dot segments.
 */
export function normalizeSessionRelPath(raw: string): string {
    if (!raw || raw.includes('\0')) {
        throw new Error(`Invalid session path: ${raw}`);
    }
    const slashed = raw.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!slashed || /^[a-zA-Z]:/.test(slashed)) {
        throw new Error(`Unsafe session path: ${raw}`);
    }
    const parts: string[] = [];
    for (const seg of slashed.split('/')) {
        if (!seg || seg === '.') {
            continue;
        }
        if (seg === '..' || seg.startsWith('.')) {
            throw new Error(`Unsafe session path: ${raw}`);
        }
        parts.push(seg);
    }
    if (parts.length === 0) {
        throw new Error(`Unsafe session path: ${raw}`);
    }
    return parts.join('/');
}

/**
 * Convert an absolute (or already-relative) path inside `workspaceRoot` into a
 * POSIX workspace-relative path, or `null` for untitled buffers or paths
 * outside `workspaceRoot`.
 */
export function toSessionRelativePath(
    workspaceRoot: string | null | undefined,
    filePath: string | null | undefined,
): string | null {
    if (!filePath) {
        return null;
    }
    const normalized = normalizeSlashesAndDrive(filePath);
    if (isUntitledBufferId(normalized)) {
        return null;
    }
    if (workspaceRoot) {
        const root = normalizeSlashesAndDrive(workspaceRoot).replace(
            /\/+$/,
            '',
        );
        if (normalized.startsWith(root + '/')) {
            const rel = normalized.slice(root.length + 1);
            return rel || null;
        }
    }
    if (!normalized.startsWith('/') && !/^[A-Z]:\//.test(normalized)) {
        return normalized;
    }
    return null;
}

/**
 * Resolve a POSIX workspace-relative path against `workspaceRoot`, preserving
 * `workspaceRoot`'s exact prefix (matching `toAbsoluteWorkspacePath` on Windows
 * and POSIX so `===` buffer identity checks always match).
 */
export function fromSessionRelativePath(
    workspaceRoot: string | null | undefined,
    relativePath: string,
): string | null {
    if (!workspaceRoot) {
        return null;
    }
    const cleanRoot = workspaceRoot.replace(/[\\/]+$/, '');
    const cleanRel = relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
    return `${cleanRoot}/${cleanRel}`;
}
