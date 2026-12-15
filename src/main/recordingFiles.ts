import * as fs from 'fs';
import * as path from 'path';

/** Sanitize a patch label or filename into a safe filesystem stem. */
export function sanitizeFileStem(name?: string | null): string {
    if (!name) return 'shoreline';
    const base = path.basename(name).replace(/\.[^.]+$/, '');
    const printable = Array.from(base, (ch) =>
        ch.charCodeAt(0) < 0x20 ? '-' : ch,
    ).join('');
    const cleaned = printable
        .replace(/[<>:"/\\|?*]+/g, '-')
        .replace(/\s+/g, '-')
        .replace(/-+/g, '-')
        .replace(/^[.-]+|[.-]+$/g, '')
        .slice(0, 80);
    return cleaned || 'shoreline';
}

/** Format `date` as local `YYYY-MM-DD_HH-MM-SS` for sortable filenames. */
export function formatRecordingTimestamp(date: Date = new Date()): string {
    const pad = (n: number) => String(n).padStart(2, '0');
    return (
        `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_` +
        `${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`
    );
}

/**
 * Create `directory` if needed and return a non-colliding file path inside it
 * of the form `<stem>_<timestamp>.<ext>`.
 */
export function resolveRecordingPath(
    directory: string,
    patchName: string | null | undefined,
    ext: string,
    now: Date = new Date(),
): string {
    fs.mkdirSync(directory, { recursive: true });
    const stem = sanitizeFileStem(patchName);
    const stamp = formatRecordingTimestamp(now);
    const cleanExt = ext.replace(/^\.+/, '');
    const base = `${stem}_${stamp}`;
    let candidate = path.join(directory, `${base}.${cleanExt}`);
    let suffix = 2;
    while (fs.existsSync(candidate)) {
        candidate = path.join(directory, `${base}-${suffix}.${cleanExt}`);
        suffix++;
    }
    return candidate;
}

/**
 * Single active streaming binary video file opened on behalf of the renderer.
 * Supports positional writes (needed by MP4/WebM muxers when finalizing headers
 * and duration metadata). Callers serialize writes on the renderer side.
 */
export class VideoRecordingFile {
    private active: {
        filePath: string;
        handle: fs.promises.FileHandle;
    } | null = null;

    get isOpen(): boolean {
        return this.active !== null;
    }

    async open(
        directory: string,
        patchName: string | null | undefined,
        ext: string,
    ): Promise<{ path: string }> {
        if (this.active) {
            await this.close(true);
        }
        const filePath = resolveRecordingPath(directory, patchName, ext);
        const handle = await fs.promises.open(filePath, 'w');
        this.active = { filePath, handle };
        return { path: filePath };
    }

    async write(chunk: Uint8Array, position: number): Promise<void> {
        const entry = this.active;
        if (!entry) {
            throw new Error('No video recording file is open');
        }
        const data = Buffer.from(chunk);
        let written = 0;
        while (written < data.byteLength) {
            const res = await entry.handle.write(
                data,
                written,
                data.byteLength - written,
                position + written,
            );
            if (res.bytesWritten === 0) {
                throw new Error('Short write while saving video recording');
            }
            written += res.bytesWritten;
        }
    }

    async close(abort = false): Promise<{ path: string } | null> {
        const entry = this.active;
        if (!entry) return null;
        this.active = null;
        try {
            await entry.handle.close();
        } catch (err) {
            if (!abort) throw err;
        }
        if (abort) {
            await fs.promises.unlink(entry.filePath).catch(() => undefined);
        }
        return { path: entry.filePath };
    }
}
