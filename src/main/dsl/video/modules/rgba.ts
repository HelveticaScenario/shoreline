/** `video_luma`: the perceived brightness of a color's red, green and blue. */
export const LUMA_HELPER = `fn video_luma(c: vec4f) -> f32 {
    return dot(c.rgb, vec3f(0.299, 0.587, 0.114));
}`;

/** An `f32` expression as an opaque gray of that level. */
export const gray = (level: string): string => `vec4f(vec3f(${level}), 1.0)`;

/** `video_peak`: the brightest of a color's red, green and blue. */
export const PEAK_HELPER = `fn video_peak(c: vec4f) -> f32 {
    return max(c.r, max(c.g, c.b));
}`;

/**
 * `video_unscale`: a color that is scaled by its alpha, without the scaling. One
 * without alpha is transparent black.
 */
export const UNSCALE_HELPER = `fn video_unscale(c: vec4f) -> vec4f {
    if (c.a <= 0.0) {
        return vec4f(0.0);
    }
    return vec4f(c.rgb / min(c.a, 1.0), c.a);
}`;

/**
 * `video_clip`: a soft edge, scaled by its alpha, with each channel clipped so that
 * it blends the color the screen shows. What covers all stays as it is.
 */
export const CLIP_HELPER = `fn video_clip(c: vec4f) -> vec4f {
    if (c.a >= 1.0) {
        return c;
    }
    let cover = max(c.a, 0.0);
    return vec4f(clamp(c.rgb, vec3f(0.0), vec3f(cover)), cover);
}`;
