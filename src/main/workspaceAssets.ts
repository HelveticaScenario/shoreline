import type { WorkspaceAssetEntry } from '../lsp/protocol';
import type { SyxFileVoices } from '../shared/dx7Voice';
import type { FileTreeEntry } from '../shared/ipcTypes';

function assetEntries(tree: readonly FileTreeEntry[]): WorkspaceAssetEntry[] {
    return tree.flatMap((entry) => {
        if (entry.type === 'directory') {
            return assetEntries(entry.children ?? []);
        }
        const { fileType } = entry;
        return fileType === undefined || fileType === 'patch'
            ? []
            : [{ kind: fileType, path: `/${entry.path}` }];
    });
}

/** The files a patch can load from a workspace's tree, for completion. */
export function workspaceAssets(
    tree: readonly FileTreeEntry[],
    syxVoices: (paths: string[]) => SyxFileVoices[],
): WorkspaceAssetEntry[] {
    const assets = assetEntries(tree);
    const syxPaths = assets
        .filter(({ kind }) => kind === 'syx')
        .map(({ path }) => path);
    const voices = new Map(
        syxVoices(syxPaths).map(({ path, names }) => [path, names]),
    );
    return assets.map((asset) => {
        const names = voices.get(asset.path);
        return names ? { ...asset, voices: names } : asset;
    });
}
