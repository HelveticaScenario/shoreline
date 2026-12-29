/**
 * WGSL functions that change a color. The video modules and the video mixer
 * share them, so `.hue()` and a track's `hue` turn a color alike.
 */

/** `hsv_to_rgb`: a color from its hue, which wraps every 1.0, and its saturation and value. */
export const HSV_TO_RGB_WGSL = `fn hsv_to_rgb(h: f32, s: f32, v: f32) -> vec3f {
    let p = abs(fract(vec3f(h) + vec3f(1.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - vec3f(3.0));
    let rgb = clamp(p - vec3f(1.0), vec3f(0.0), vec3f(1.0));
    return clamp(v, 0.0, 1.0) * mix(vec3f(1.0), rgb, clamp(s, 0.0, 1.0));
}`;

/** `rgb_to_hsv`: the hue, saturation and value of a color. */
export const RGB_TO_HSV_WGSL = `fn rgb_to_hsv(c: vec3f) -> vec3f {
    let k = vec4f(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
    let p = mix(vec4f(c.bg, k.wz), vec4f(c.gb, k.xy), step(c.b, c.g));
    let q = mix(vec4f(p.xyw, c.r), vec4f(c.r, p.yzx), step(p.x, c.r));
    let d = q.x - min(q.w, q.y);
    let e = 1.0e-10;
    return vec3f(abs(q.z + (q.w - q.y) / (6.0 * d + e)), d / (q.x + e), q.x);
}`;

/**
 * `video_hue`: a color with `amount` turns added to its hue; the alpha is kept.
 * It calls {@link HSV_TO_RGB_WGSL} and {@link RGB_TO_HSV_WGSL}.
 */
export const HUE_WGSL = `fn video_hue(c: vec4f, amount: f32) -> vec4f {
    let hsv = rgb_to_hsv(c.rgb);
    return vec4f(hsv_to_rgb(hsv.x + amount, hsv.y, hsv.z), c.a);
}`;

/**
 * `video_saturate`: a color with each channel's distance from its gray scaled
 * by `amount`; the alpha is kept. The gray is weighted as Hydra's is.
 */
export const SATURATE_WGSL = `fn video_saturate(c: vec4f, amount: f32) -> vec4f {
    let gray = vec3f(dot(c.rgb, vec3f(0.2125, 0.7154, 0.0721)));
    return vec4f(mix(gray, c.rgb, amount), c.a);
}`;
