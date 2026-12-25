import { isCanaryVersion } from '../shared/releaseNotes';

/**
 * The Squirrel feed that serves `version` of `repo` to an app running
 * `currentVersion`. update.electronjs.org skips prereleases, so a canary is
 * its own feed: Squirrel.Mac reads a JSON file among its assets and
 * Squirrel.Windows the RELEASES file beside it.
 */
export function updateFeedUrl({
    arch,
    currentVersion,
    platform,
    repo,
    version,
}: {
    arch: string;
    currentVersion: string;
    platform: NodeJS.Platform;
    repo: string;
    version: string;
}): string {
    if (isCanaryVersion(version)) {
        const assets = `https://github.com/${repo}/releases/download/v${version}`;
        return platform === 'darwin'
            ? `${assets}/feed-darwin-${arch}.json`
            : assets;
    }
    // Update.electronjs.org maps plain "darwin" to "darwin-x64", so the arch
    // is explicit to serve the arm64 asset on Apple Silicon.
    const feedPlatform = platform === 'darwin' ? `darwin-${arch}` : platform;
    return `https://update.electronjs.org/${repo}/${feedPlatform}/${currentVersion}`;
}
