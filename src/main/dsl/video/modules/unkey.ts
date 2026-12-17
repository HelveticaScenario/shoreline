import {
    CAPTURE_PATCH_HEIGHT,
    CAPTURE_PATCH_WIDTH,
    CAPTURE_STRIP_PATCHES,
    capturePatchCenter,
} from '../../../../shared/video/captureKey';
import type { VideoModuleDef } from './types';

const wgsl = (value: number) => value.toFixed(6);

/**
 * How far a color lies from the backing toward the key, in the captured
 * colors: 0 at the backing, 1 at the key.
 */
const LEVEL_HELPER = `fn video_unkey_level(x: vec3f, backing: vec3f, toward: vec3f) -> f32 {
    return dot(x - backing, toward) / max(dot(toward, toward), 0.000001);
}`;

/**
 * Recovers the code layer from captured color `c` at `uv`, given the strip's
 * patches as captured. Mixes of backing and key lie on the line between the
 * two and come back as the backing at the opacity the mix shows; anything off
 * that line is text and comes back opaque. The half patch's level gives the
 * exponent that straightens a capture's level curve, and the code patch the
 * code's opacity, which is undone before the backing is read. The strip
 * itself comes back transparent.
 */
const UNKEY_HELPER = `fn video_unkey(uv: vec2f, c: vec4f, key: vec4f, backing: vec4f, half: vec4f, code: vec4f) -> vec4f {
    let toward = key.rgb - backing.rgb;
    let curve = -1.0 / log2(clamp(video_unkey_level(half.rgb, backing.rgb, toward), 0.05, 0.95));
    let opacity = 1.0 - pow(clamp(video_unkey_level(code.rgb, backing.rgb, toward), 0.000001, 1.0), curve);
    let x = (c.rgb - (1.0 - opacity) * key.rgb) / max(opacity, 0.004);
    let level = clamp(video_unkey_level(x, backing.rgb, toward), 0.000001, 1.0);
    let off = length(x - backing.rgb - level * toward) / max(length(toward), 0.000001);
    let text = smoothstep(0.06, 0.15, off);
    let alpha = opacity * mix(1.0 - pow(level, curve), 1.0, text);
    let strip = step(uv.x, ${wgsl(CAPTURE_STRIP_PATCHES.length * CAPTURE_PATCH_WIDTH)}) * step(uv.y, ${wgsl(CAPTURE_PATCH_HEIGHT)});
    let shown = alpha * (1.0 - strip) * step(0.004, opacity);
    return vec4f(clamp(mix(backing.rgb, x, text), vec3f(0.0), vec3f(1.0)), shown);
}`;

/**
 * The code of a performer captured in capture key mode, with the key taken
 * out: reads the calibration strip from `input` at fixed coordinates, so the
 * captured picture must fill the frame as the sender's window did.
 */
export const unkey: VideoModuleDef = {
    inputs: { input: 'rgba' },
    warped: ['input'],
    output: 'rgba',
    helpers: [LEVEL_HELPER, UNKEY_HELPER],
    emit: ({ input }) => {
        const patch = (name: (typeof CAPTURE_STRIP_PATCHES)[number]) => {
            const [x, y] = capturePatchCenter(name);
            return `${input}(vec2f(${wgsl(x)}, ${wgsl(y)}))`;
        };
        return `video_unkey(uv, ${input}(uv), ${patch('key')}, ${patch('backing')}, ${patch('half')}, ${patch('code')})`;
    },
};
