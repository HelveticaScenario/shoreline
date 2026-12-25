import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { whatsNewSince, type ReleaseNotes } from '../../shared/releaseNotes';
import { loadSeenCanaryNotes, saveSeenCanaryNotes } from '../seenCanaryNotes';

const canary = (n: number, entries: string[]): ReleaseNotes => ({
    date: null,
    sections: { New: entries },
    version: `0.5.0-canary${n}`,
});

describe('seen canary notes', () => {
    let dir: string;
    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seen-notes-'));
    });
    afterEach(() => fs.rmSync(dir, { force: true, recursive: true }));

    test('leave only what an updated canary adds', () => {
        const file = path.join(dir, 'seen.json');
        saveSeenCanaryNotes(file, canary(1, ['A']));
        const seen = loadSeenCanaryNotes(file);
        // An updated app bundles its own canary's notes alone.
        const bundled = [canary(2, ['A', 'B'])];
        expect(
            whatsNewSince(
                seen ? [...bundled, seen] : bundled,
                '0.5.0-canary1',
                '0.5.0-canary2',
                false,
            ).map((notes) => notes.sections.New),
        ).toEqual([['B']]);
    });

    test('read as none when missing or malformed', () => {
        const file = path.join(dir, 'seen.json');
        expect(loadSeenCanaryNotes(file)).toBeNull();
        fs.writeFileSync(file, '{"version":1}');
        expect(loadSeenCanaryNotes(file)).toBeNull();
    });
});
