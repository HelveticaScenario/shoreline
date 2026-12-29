import { FRAME_EDGES } from '../../../../shared/video/videoMix';
import type { VideoModuleDef } from './types';

/** The `edge` of a read of a stored frame: what lies beyond its border. */
export const EDGE_PARAM = {
    edge: { default: 'clamp', values: FRAME_EDGES },
} as const satisfies VideoModuleDef['params'];

/** `edge_mirror`: where a read at `q` samples a frame of 0 to 1 that reflects at its border. */
export const MIRROR_HELPER = `fn edge_mirror(q: vec2f) -> vec2f {
    return vec2f(1.0) - abs(vec2f(1.0) - 2.0 * fract(q * 0.5));
}`;

/**
 * The WGSL of the color that `texture`, a stored frame, has at `at`, with `edge`
 * beyond its border. A repeated frame has a sampler of its own, which blends its
 * last pixels into its first.
 */
export function sampleFrame(texture: string, at: string, edge: string): string {
    const sampler = edge === 'repeat' ? 'repeat_sampler' : 'tex_sampler';
    const place = edge === 'mirror' ? `edge_mirror(${at})` : at;
    return `textureSampleLevel(${texture}, ${sampler}, ${place}, 0.0)`;
}
