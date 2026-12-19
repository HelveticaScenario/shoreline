/**
 * Single source of truth for multiplayer session path & line-ending helpers,
 * shared across Main and Renderer (free of Node.js / Electron dependencies).
 */

const UNTITLED_BUFFER_RE = /^(?:\/?untitled-|untitled:)(\d+)$/i;
const SESSION_UNTITLED_RE = /^untitled:(\d+)$/i;

/**
 * Single source of truth for valid session slot & semantic-facet claim IDs
 * across Host claim storage and wire protocol schemas.
 */
export const SLOT_ID_RE = /^(?:track|const|stmt|setting|call):[^\r\n]{1,512}$/;

/** Whether `slotId` is a valid session slot or semantic-facet claim ID. */
export function isValidClaimSlotId(slotId: string): boolean {
    return SLOT_ID_RE.test(slotId);
}

/** Normalize CRLF and lone CR line endings to LF. */
export function normalizeLf(value: string): string {
    return value.includes('\r') ? value.replace(/\r\n?/g, '\n') : value;
}

/** Whether `p` is a canonical session untitled buffer path (`untitled:1`). */
export function isSessionUntitledPath(p: string | null | undefined): boolean {
    return Boolean(p && SESSION_UNTITLED_RE.test(p));
}

/** Convert any untitled buffer id (`untitled-1`, `/untitled-1`, `untitled:1`) to canonical `untitled:1`, or null. */
export function toUntitledSessionPath(
    id: string | null | undefined,
): string | null {
    if (!id) {
        return null;
    }
    const match = UNTITLED_BUFFER_RE.exec(id);
    return match ? `untitled:${match[1]}` : null;
}

/** Convert canonical session untitled path (`untitled:1`) to renderer buffer id (`untitled-1`), or null. */
export function fromUntitledSessionPath(
    sessionPath: string | null | undefined,
): string | null {
    if (!sessionPath) {
        return null;
    }
    const match = SESSION_UNTITLED_RE.exec(sessionPath);
    return match ? `untitled-${match[1]}` : null;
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
 * Normalize a workspace-relative path (or canonical `untitled:<n>` virtual
 * buffer path) to POSIX form, rejecting empty paths, traversal (`..`), drive
 * prefixes, NUL bytes, and hidden dot segments. A file named `untitled-<n>`
 * stays a file: only `toSessionRelativePath` maps renderer untitled buffer ids.
 */
export function normalizeSessionRelPath(raw: string): string {
    if (!raw || raw.includes('\0')) {
        throw new Error(`Invalid session path: ${raw}`);
    }
    const untitled = SESSION_UNTITLED_RE.exec(raw);
    if (untitled) {
        return `untitled:${untitled[1]}`;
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
 * POSIX workspace-relative path, or canonical `untitled:<n>` for untitled
 * buffers, or `null` for paths outside `workspaceRoot`.
 */
export function toSessionRelativePath(
    workspaceRoot: string | null | undefined,
    filePath: string | null | undefined,
): string | null {
    if (!filePath) {
        return null;
    }
    const normalized = normalizeSlashesAndDrive(filePath);
    const untitled = toUntitledSessionPath(normalized);
    if (untitled) {
        return untitled;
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
 * Resolve a POSIX workspace-relative path against `workspaceRoot` (preserving
 * `workspaceRoot`'s exact prefix), or resolve a canonical `untitled:<n>` path
 * back to its renderer untitled buffer id (`untitled-<n>`).
 */
export function fromSessionRelativePath(
    workspaceRoot: string | null | undefined,
    relativePath: string,
): string | null {
    const untitledId = fromUntitledSessionPath(relativePath);
    if (untitledId) {
        return untitledId;
    }
    if (!workspaceRoot) {
        return null;
    }
    const cleanRoot = workspaceRoot.replace(/[\\/]+$/, '');
    const cleanRel = relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
    return `${cleanRoot}/${cleanRel}`;
}
