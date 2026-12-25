import * as fs from 'fs';
import { z } from 'zod';
import type { ReleaseNotes } from '../shared/releaseNotes';

/**
 * The notes of the last canary whose release notes were shown. A canary's
 * notes repeat everything since the last release, and its bundled changelog
 * holds no earlier canary, so telling what a newer one adds needs these.
 */
const SeenNotesSchema: z.ZodType<ReleaseNotes> = z.object({
    date: z.string().nullable(),
    sections: z.object({
        Breaking: z.array(z.string()).optional(),
        Fixed: z.array(z.string()).optional(),
        Improved: z.array(z.string()).optional(),
        New: z.array(z.string()).optional(),
    }),
    version: z.string(),
});

/** Null when none are saved or the file is unreadable. */
export function loadSeenCanaryNotes(file: string): ReleaseNotes | null {
    try {
        return SeenNotesSchema.parse(JSON.parse(fs.readFileSync(file, 'utf8')));
    } catch {
        return null;
    }
}

export function saveSeenCanaryNotes(file: string, notes: ReleaseNotes): void {
    try {
        fs.writeFileSync(file, JSON.stringify(notes), 'utf8');
    } catch (error) {
        console.warn('[release-notes] Saving seen notes failed:', error);
    }
}
