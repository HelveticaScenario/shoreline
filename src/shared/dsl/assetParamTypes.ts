import type { AssetKind } from '../assetFiles';

/**
 * The kind of file each schema `$def` a patch writes as a file path names.
 * The DSL resolves each to the value the engine reads through its entry in
 * `ASSET_PARAM_TYPES` (`src/main/dsl/assetParams.ts`).
 */
export const ASSET_PARAM_KINDS = {
    Drawing: 'drawing',
    Dx7Voice: 'syx',
    Wav: 'wav',
} as const satisfies Record<string, AssetKind>;

export type AssetParamTypeName = keyof typeof ASSET_PARAM_KINDS;

export function isAssetParamTypeName(
    def: string | null | undefined,
): def is AssetParamTypeName {
    return def != null && Object.hasOwn(ASSET_PARAM_KINDS, def);
}
