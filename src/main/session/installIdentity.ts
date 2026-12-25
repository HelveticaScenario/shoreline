import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

const IDENTITY_FILE = 'session-identity';

/**
 * Reads the secret this install keeps in `dir`, creating it on first use.
 * Where `dir` cannot be written, every call returns a new one.
 */
export function readInstallIdentity(dir: string): string {
    const file = path.join(dir, IDENTITY_FILE);
    try {
        const stored = fs.readFileSync(file, 'utf8').trim();
        if (stored) {
            return stored;
        }
    } catch {
        // Nothing stored yet.
    }
    const identity = randomUUID();
    try {
        fs.writeFileSync(file, identity, { encoding: 'utf8', mode: 0o600 });
    } catch (err) {
        console.warn('[session] could not store the install identity:', err);
    }
    return identity;
}
