import { EDGE_PARAM, MIRROR_HELPER, sampleFrame } from './frameEdge';
import { UNSCALE_HELPER } from './rgba';
import type { VideoModuleDef } from './types';

/** The coordinate being drawn, as textures count it: from the top. */
const TEXTURE_UV = 'vec2f(uv.x, 1.0 - uv.y)';

/**
 * The picture of another track on this frame. Its color is scaled by its alpha.
 * Beyond the frame border it is the color at the border.
 */
export const trackRead: VideoModuleDef = {
    inputs: {},
    resource: 'track',
    output: 'rgba',
    emit: (_args, _params, { texture }) =>
        sampleFrame(texture, TEXTURE_UV, 'clamp'),
};

/** The finished picture 0 of this frame, which the main function is given. */
export const mixRead: VideoModuleDef = {
    inputs: {},
    resource: 'mix',
    output: 'rgba',
    helpers: [UNSCALE_HELPER],
    emit: (_args, _params, { texture }) =>
        `video_unscale(${sampleFrame(texture, TEXTURE_UV, 'clamp')})`,
};

/** The mix of a group's tracks on this frame. Its color is scaled by its alpha. */
export const groupRead: VideoModuleDef = {
    inputs: {},
    resource: 'group',
    output: 'rgba',
    emit: (_args, _params, { texture }) =>
        sampleFrame(texture, TEXTURE_UV, 'clamp'),
};

/** What a frame delay stored on the previous frame, as it was given it. */
export const delayRead: VideoModuleDef = {
    inputs: {},
    resource: 'delay',
    output: 'rgba',
    emit: (_args, _params, { texture }) =>
        sampleFrame(texture, TEXTURE_UV, 'clamp'),
};

/** A finished picture of the previous frame, by its number. Its color is scaled by its alpha. */
export const pictureRead: VideoModuleDef = {
    inputs: {},
    resource: 'picture',
    output: 'rgba',
    params: EDGE_PARAM,
    helpers: [MIRROR_HELPER],
    emit: (_args, { edge }, { texture }) =>
        sampleFrame(texture, TEXTURE_UV, edge),
};
