import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { expect, it } from 'vitest';
import { readInstallIdentity } from '../installIdentity';
import { guestKeyFor } from '../roomCode';

it('keeps one identity per install, whose guest key differs per room', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shoreline-identity-'));
    try {
        const identity = readInstallIdentity(dir);
        expect(readInstallIdentity(dir)).toBe(identity);
        const key = guestKeyFor('reef-tide-1234', identity);
        expect(key).not.toContain(identity);
        expect(guestKeyFor(' Reef-Tide-1234', identity)).toBe(key);
        expect(guestKeyFor('salt-cove-1234', identity)).not.toBe(key);
    } finally {
        fs.rmSync(dir, { force: true, recursive: true });
    }
});
