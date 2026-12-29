import {
    GROUP_FUNCTION_GIVES_NO_PICTURE_MESSAGE,
    NOT_A_GROUP_FUNCTION_MESSAGE,
    type PatchLocation,
} from '@shoreline/lang';
import { lineSuffix } from '../captureSourceLocation';
import { describe } from './videoBuilderTypes';
import { VideoOutput } from './VideoOutput';

/**
 * What `process`, given to `$v.group` at `location`, makes of the group's
 * `mix`: the mix as it is when left out.
 */
export function processedMix(
    process: unknown,
    mix: VideoOutput,
    location: PatchLocation | undefined,
): VideoOutput {
    if (process === undefined) return mix;
    if (typeof process !== 'function') {
        throw new Error(
            `${NOT_A_GROUP_FUNCTION_MESSAGE}, got ${describe(process)}`,
        );
    }
    const played: unknown = process(mix);
    if (!(played instanceof VideoOutput)) {
        throw new Error(
            `${GROUP_FUNCTION_GIVES_NO_PICTURE_MESSAGE}, got ${describe(played)}${lineSuffix(location)}`,
        );
    }
    return played;
}
