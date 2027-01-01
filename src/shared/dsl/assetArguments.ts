/**
 * Which kind of file each DSL call takes where: `$sampler('/…')` takes an audio
 * file, `$mi.sixOp`'s voice a DX7 voice, `$v.image` an image, `$v.videoPlaylist`
 * a list of videos.
 */

import type { AssetKind } from '../assetFiles';

/** A kind of file, or a list of files of one kind. */
export type AssetArgument = AssetKind | { listOf: AssetKind };

/**
 * The file kind each positional argument takes, by index, of every DSL call
 * that takes a file, keyed by dotted call name (`$sampler`, `$v.image`).
 */
export type AssetArguments = Record<string, Record<number, AssetArgument>>;

/** The calls that take a file without being a module. */
export const GLOBAL_ASSET_ARGUMENTS: AssetArguments = {
    '$v.image': { 0: 'image' },
    '$v.video': { 0: 'video' },
    '$v.videoPlaylist': { 0: { listOf: 'video' } },
    $wavMeta: { 0: 'wav' },
};
