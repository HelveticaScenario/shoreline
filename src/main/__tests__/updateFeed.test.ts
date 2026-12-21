import { describe, expect, test } from 'vitest';
import { updateFeedUrl } from '../updateFeed';

const app = {
    arch: 'arm64',
    currentVersion: '0.4.0',
    repo: 'owner/repo',
} as const;

describe('updateFeedUrl', () => {
    test('serves releases from update.electronjs.org', () => {
        expect(
            updateFeedUrl({ ...app, platform: 'darwin', version: '0.5.0' }),
        ).toBe('https://update.electronjs.org/owner/repo/darwin-arm64/0.4.0');
        expect(
            updateFeedUrl({ ...app, platform: 'win32', version: '0.5.0' }),
        ).toBe('https://update.electronjs.org/owner/repo/win32/0.4.0');
    });

    test("serves a canary from its own release's assets", () => {
        const version = '0.5.0-canary261220153000';
        const assets = `https://github.com/owner/repo/releases/download/v${version}`;
        expect(updateFeedUrl({ ...app, platform: 'darwin', version })).toBe(
            `${assets}/feed-darwin-arm64.json`,
        );
        expect(updateFeedUrl({ ...app, platform: 'win32', version })).toBe(
            assets,
        );
    });
});
