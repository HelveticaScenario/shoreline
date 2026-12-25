import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const protocolMock = vi.hoisted(() => ({
    handler: null as ((request: Request) => Promise<Response>) | null,
}));
vi.mock('electron', () => ({
    protocol: {
        handle: (
            _scheme: string,
            handler: (request: Request) => Promise<Response>,
        ) => {
            protocolMock.handler = handler;
        },
    },
}));

const {
    handleMediaProtocol,
    mediaFileExists,
    parseByteRange,
    resolveMediaFile,
} = await import('../mediaProtocol');
const { mediaUrl } = await import('../../shared/video/mediaUrl');

let scratch: string;

beforeAll(() => {
    scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'media-protocol-'));
});

afterAll(() => {
    fs.rmSync(scratch, { force: true, recursive: true });
});

/** A new empty folder under the test's scratch folder. */
function folder(name: string): string {
    const dir = path.join(scratch, name);
    fs.mkdirSync(dir);
    return dir;
}

describe('media files', () => {
    let root: string;
    let outside: string;

    beforeAll(() => {
        root = folder('media-root');
        fs.mkdirSync(path.join(root, 'pictures'));
        fs.writeFileSync(path.join(root, 'pictures', 'photo.png'), 'x');
        outside = path.join(scratch, 'secret.png');
        fs.writeFileSync(outside, 'x');
    });

    it('resolves a path inside the workspace', () => {
        expect(resolveMediaFile(root, mediaUrl('pictures/photo.png'))).toBe(
            path.join(root, 'pictures', 'photo.png'),
        );
    });

    const stays = (resolved: string | null) =>
        resolved === null || resolved.startsWith(root + path.sep);

    it('never resolves outside the workspace folder, however the path is written', () => {
        for (const url of [
            mediaUrl('../secret.png'),
            'shoreline-media://workspace/%2e%2e/secret.png',
            'shoreline-media://workspace/%2E%2E%2Fsecret.png',
            mediaUrl('pictures/../../secret.png'),
            'shoreline-media://workspace/..%5Csecret.png',
        ]) {
            const resolved = resolveMediaFile(root, url);
            expect(stays(resolved)).toBe(true);
            expect(resolved).not.toBe(outside);
        }
    });

    it('refuses the workspace folder itself, a bad URL, or no workspace', () => {
        expect(
            resolveMediaFile(root, 'shoreline-media://workspace/'),
        ).toBeNull();
        expect(resolveMediaFile(root, 'https://example.com/a.png')).toBeNull();
        expect(
            resolveMediaFile(
                root,
                'shoreline-media://remote/pictures/photo.png',
            ),
        ).toBeNull();
        expect(
            resolveMediaFile(null, mediaUrl('pictures/photo.png')),
        ).toBeNull();
    });

    it('does not mistake a sibling folder with the same prefix for the workspace', () => {
        const sibling = folder('media-root-other');
        fs.writeFileSync(path.join(sibling, 'a.png'), 'x');
        // Encoded slashes keep the `..` out of URL normalization, so the path
        // reaches the containment check as `../media-root-other/a.png`.
        const url = `shoreline-media://workspace/${encodeURIComponent(
            `../${path.basename(sibling)}/a.png`,
        )}`;
        expect(resolveMediaFile(root, url)).toBeNull();
    });

    it('reports whether a workspace file exists', () => {
        expect(mediaFileExists(root, 'pictures/photo.png')).toBe(true);
        expect(mediaFileExists(root, 'pictures/missing.png')).toBe(false);
        expect(mediaFileExists(root, '../secret.png')).toBe(false);
        expect(mediaFileExists(null, 'pictures/photo.png')).toBe(false);
    });
});

describe('byte ranges', () => {
    it('reads a closed, an open and a suffix range', () => {
        expect(parseByteRange('bytes=10-19', 100)).toEqual({
            start: 10,
            end: 19,
        });
        expect(parseByteRange('bytes=90-', 100)).toEqual({
            start: 90,
            end: 99,
        });
        expect(parseByteRange('bytes=-10', 100)).toEqual({
            start: 90,
            end: 99,
        });
    });

    it('clips an end past the file and a suffix longer than it', () => {
        expect(parseByteRange('bytes=90-500', 100)).toEqual({
            start: 90,
            end: 99,
        });
        expect(parseByteRange('bytes=-500', 100)).toEqual({
            start: 0,
            end: 99,
        });
    });

    it('answers no header, or one it does not understand, with the whole file', () => {
        expect(parseByteRange(null, 100)).toBeNull();
        expect(parseByteRange('bytes=0-1,5-9', 100)).toBeNull();
        expect(parseByteRange('items=0-1', 100)).toBeNull();
        expect(parseByteRange('bytes=-', 100)).toBeNull();
    });

    it('rejects a range outside the file', () => {
        expect(parseByteRange('bytes=100-', 100)).toBe('unsatisfiable');
        expect(parseByteRange('bytes=50-10', 100)).toBe('unsatisfiable');
        expect(parseByteRange('bytes=-0', 100)).toBe('unsatisfiable');
    });
});

describe('serving media', () => {
    let root: string;

    beforeAll(() => {
        root = folder('media-serve');
        fs.mkdirSync(path.join(root, 'clips'));
        fs.writeFileSync(path.join(root, 'clips', 'a.mp4'), '0123456789');
        handleMediaProtocol(() => root);
    });
    const get = (relative: string, range?: string) =>
        protocolMock.handler!(
            new Request(mediaUrl(relative), {
                headers: range === undefined ? {} : { Range: range },
            }),
        );

    it('serves the whole file with the range support a video needs to seek', async () => {
        const response = await get('clips/a.mp4');
        expect(response.status).toBe(200);
        expect(response.headers.get('Accept-Ranges')).toBe('bytes');
        expect(response.headers.get('Content-Type')).toBe('video/mp4');
        expect(response.headers.get('Content-Length')).toBe('10');
        expect(await response.text()).toBe('0123456789');
    });

    it('serves the bytes of a range as partial content', async () => {
        const response = await get('clips/a.mp4', 'bytes=3-5');
        expect(response.status).toBe(206);
        expect(response.headers.get('Content-Range')).toBe('bytes 3-5/10');
        expect(response.headers.get('Content-Length')).toBe('3');
        expect(await response.text()).toBe('345');
    });

    it('serves from an offset to the end', async () => {
        const response = await get('clips/a.mp4', 'bytes=7-');
        expect(response.status).toBe(206);
        expect(await response.text()).toBe('789');
    });

    it('refuses a range outside the file', async () => {
        const response = await get('clips/a.mp4', 'bytes=20-');
        expect(response.status).toBe(416);
        expect(response.headers.get('Content-Range')).toBe('bytes */10');
    });

    it('does not find a file that is missing', async () => {
        expect((await get('clips/none.mp4')).status).toBe(404);
    });

    it('serves only media files', async () => {
        fs.writeFileSync(path.join(root, 'notes.txt'), 'x');
        expect((await get('notes.txt')).status).toBe(404);
        expect(mediaFileExists(root, 'notes.txt')).toBe(false);
    });

    it('does not find a folder, whatever its name', async () => {
        fs.mkdirSync(path.join(root, 'folder.mp4'));
        expect((await get('folder.mp4')).status).toBe(404);
        expect(mediaFileExists(root, 'folder.mp4')).toBe(false);
    });

    it('follows a link inside the workspace', async () => {
        fs.symlinkSync(
            path.join(root, 'clips', 'a.mp4'),
            path.join(root, 'inside.mp4'),
        );
        const response = await get('inside.mp4');
        expect(response.status).toBe(200);
        expect(await response.text()).toBe('0123456789');
    });

    it('follows a link out of the workspace', async () => {
        const outside = folder('media-out');
        fs.writeFileSync(path.join(outside, 'linked.mp4'), 'linked');
        fs.symlinkSync(
            path.join(outside, 'linked.mp4'),
            path.join(root, 'file-link.mp4'),
        );
        fs.symlinkSync(outside, path.join(root, 'folder-link'));
        expect(await (await get('file-link.mp4')).text()).toBe('linked');
        expect(await (await get('folder-link/linked.mp4')).text()).toBe(
            'linked',
        );
        expect(mediaFileExists(root, 'folder-link/linked.mp4')).toBe(true);
    });
});
