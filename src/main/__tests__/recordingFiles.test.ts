import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import {
    formatRecordingTimestamp,
    resolveRecordingPath,
    sanitizeFileStem,
    VideoRecordingFile,
} from '../recordingFiles';

const tempDirs: string[] = [];

function makeTempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shoreline-rec-test-'));
    tempDirs.push(dir);
    return dir;
}

afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
        fs.rmSync(dir, { force: true, recursive: true });
    }
});

describe('recordingFiles path helpers', () => {
    it('sanitizes patch names into clean filename stems', () => {
        expect(sanitizeFileStem('acid-bass.sl')).toBe('acid-bass');
        expect(sanitizeFileStem('/workspace/sets/Live Set #1.sl')).toBe(
            'Live-Set-#1',
        );
        expect(sanitizeFileStem('foo:bar/baz*?')).toBe('baz');
        expect(sanitizeFileStem('')).toBe('shoreline');
        expect(sanitizeFileStem(null)).toBe('shoreline');
    });

    it('formats local timestamps as YYYY-MM-DD_HH-MM-SS', () => {
        const d = new Date(2026, 11, 15, 9, 5, 3);
        expect(formatRecordingTimestamp(d)).toBe('2026-12-15_09-05-03');
    });

    it('creates missing directories and avoids filename collisions', () => {
        const root = makeTempDir();
        const nested = path.join(root, 'nested', 'takes');
        const fixedDate = new Date(2026, 0, 2, 3, 4, 5);

        const first = resolveRecordingPath(nested, 'pad.sl', 'wav', fixedDate);
        expect(first).toBe(path.join(nested, 'pad_2026-01-02_03-04-05.wav'));
        expect(fs.existsSync(nested)).toBe(true);

        fs.writeFileSync(first, 'take1');
        const second = resolveRecordingPath(nested, 'pad.sl', 'wav', fixedDate);
        expect(second).toBe(path.join(nested, 'pad_2026-01-02_03-04-05-2.wav'));
    });
});

describe('VideoRecordingFile', () => {
    it('writes positional chunks and header patches cleanly', async () => {
        const dir = makeTempDir();
        const file = new VideoRecordingFile();

        const { path: filePath } = await file.open(dir, 'demo.sl', 'mp4');
        expect(file.isOpen).toBe(true);
        await file.write(new Uint8Array([0, 0, 0, 0, 10, 20]), 0);
        await file.write(new Uint8Array([30, 40]), 6);
        // Patch the first 4 bytes at offset 0 (like an MP4/WebM header patch)
        await file.write(new Uint8Array([1, 2, 3, 4]), 0);
        const closed = await file.close(false);

        expect(file.isOpen).toBe(false);
        expect(closed?.path).toBe(filePath);
        const bytes = fs.readFileSync(filePath);
        expect([...bytes]).toEqual([1, 2, 3, 4, 10, 20, 30, 40]);
    });

    it('removes the partial file when aborted', async () => {
        const dir = makeTempDir();
        const file = new VideoRecordingFile();

        const { path: filePath } = await file.open(dir, 'aborted', 'webm');
        await file.write(new Uint8Array([9, 8, 7]), 0);
        await file.close(true);

        expect(file.isOpen).toBe(false);
        expect(fs.existsSync(filePath)).toBe(false);
    });
});
