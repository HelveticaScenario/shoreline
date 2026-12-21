import { afterEach, describe, expect, test, vi } from 'vitest';
import { fetchPublishedReleases, latestForApp } from '../releaseNotesSource';

const release = (tag: string, prerelease: boolean, draft = false) => ({
    body: '### New\n\n- A reverb.',
    draft,
    html_url: `https://example.com/${tag}`,
    prerelease,
    published_at: null,
    tag_name: tag,
});

describe('fetchPublishedReleases', () => {
    afterEach(() => vi.unstubAllGlobals());

    test('keeps releases and canaries, newest first', async () => {
        vi.stubGlobal('fetch', () =>
            Promise.resolve(
                Response.json([
                    release('v0.4.0', false),
                    release('v0.5.0-canary2', true, true),
                    release('v0.5.0-canary1', true),
                    release('v0.5.0-rc.1', true),
                    release('v0.6.0', true),
                    release('v0.4.1', false),
                ]),
            ),
        );
        const releases = await fetchPublishedReleases('owner/repo');
        expect(releases?.map((r) => r.notes.version)).toEqual([
            '0.5.0-canary1',
            '0.4.1',
            '0.4.0',
        ]);
        const latest = (version: string) =>
            releases && latestForApp(releases, version)?.notes.version;
        expect(latest('0.4.0')).toBe('0.4.1');
        expect(latest('0.4.1-canary1')).toBe('0.5.0-canary1');
    });
});
