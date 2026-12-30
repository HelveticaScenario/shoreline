import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { stampPatchVersionSource } from '../../shared/patchVersionStamp';
import { withLineEndingsOf } from '../lineEndings';

let dir: string;
beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-line-endings-'));
});
afterEach(() => {
    fs.rmSync(dir, { force: true, recursive: true });
});

/** What is written over a file that holds `onDisk`. */
function writtenOver(onDisk: string, text: string): string {
    const file = path.join(dir, 'song.sl');
    fs.writeFileSync(file, onDisk);
    return withLineEndingsOf(file, text);
}

describe('the text written to a patch file', () => {
    test('keeps the Windows line endings the file has', () => {
        expect(writtenOver('a: 1\r\nb: 2\r\n', 'a: 1\nb: 3\nc: 4\n')).toBe(
            'a: 1\r\nb: 3\r\nc: 4\r\n',
        );
    });

    test('keeps those of a patch under a header without them', () => {
        const stamped = stampPatchVersionSource('a: 1\r\nb: 2\r\n', '0.11.2');
        expect(writtenOver(stamped, 'a: 1\nb: 3\n')).toBe('a: 1\r\nb: 3\r\n');
    });

    test('keeps the line endings of any other file, and of a new one', () => {
        expect(writtenOver('a: 1\nb: 2\n', 'a: 1\nb: 3\n')).toBe(
            'a: 1\nb: 3\n',
        );
        expect(withLineEndingsOf(path.join(dir, 'new.sl'), 'a: 1\n')).toBe(
            'a: 1\n',
        );
    });
});
