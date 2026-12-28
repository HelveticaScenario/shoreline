import { TRANSFORM_HELPER } from './transform';
import type { VideoModuleDef } from './types';

/**
 * What a frame delay stored on the previous frame, resampled through a
 * transform: `zoom` magnifies about the center, `rotate` turns by that many
 * turns, and `shiftX`/`shiftY` move the picture by that fraction of the frame.
 * `edge` decides what lies beyond the frame border.
 */
export const feedbackRead: VideoModuleDef = {
    inputs: {
        zoom: 'number',
        rotate: 'number',
        shiftX: 'number',
        shiftY: 'number',
    },
    resource: 'delay',
    output: 'rgba',
    params: {
        edge: { values: ['clamp', 'repeat', 'mirror'], default: 'clamp' },
    },
    helpers: [
        TRANSFORM_HELPER,
        `fn feedback_clamp(q: vec2f) -> vec2f {
    return clamp(q, vec2f(0.0), vec2f(1.0));
}`,
        `fn feedback_repeat(q: vec2f) -> vec2f {
    return fract(q);
}`,
        `fn feedback_mirror(q: vec2f) -> vec2f {
    return vec2f(1.0) - abs(vec2f(1.0) - 2.0 * fract(q * 0.5));
}`,
        `fn feedback_texcoord(q: vec2f) -> vec2f {
    return vec2f(q.x, 1.0 - q.y);
}`,
    ],
    emit: ({ zoom, rotate, shiftX, shiftY }, { edge }, { texture }) =>
        `textureSampleLevel(${texture}, tex_sampler, feedback_texcoord(feedback_${edge}(video_transform(uv, ${zoom}, ${rotate}, vec2f(${shiftX}, ${shiftY})))), 0.0)`,
};
