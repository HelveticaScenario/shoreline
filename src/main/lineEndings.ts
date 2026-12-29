import fs from 'node:fs';
import { stripPatchVersionStamp } from '../shared/patchVersionStamp';

/**
 * `text`, which the app holds with `\n` line endings, as the file at `absPath`
 * is written: a file that has Windows line endings keeps them. The header that
 * Shoreline writes at the top can have others than the patch below it.
 */
export function withLineEndingsOf(absPath: string, text: string): string {
    let onDisk: string;
    try {
        onDisk = stripPatchVersionStamp(fs.readFileSync(absPath, 'utf-8'));
    } catch {
        return text;
    }
    return /^[^\n]*\r\n/.test(onDisk) ? text.replace(/\r?\n/g, '\r\n') : text;
}
