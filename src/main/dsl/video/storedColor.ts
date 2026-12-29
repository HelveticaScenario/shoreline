import { CLIP_HELPER, PEAK_HELPER, UNSCALE_HELPER } from './modules/rgba';

/**
 * How a texture holds a color, its channels and alpha within 0..1. `scaled` has
 * the color scaled by the alpha, as every layer and finished picture does, so that
 * they lie over one another. `apart` leaves the two apart, so the editor can show a
 * preview's transparency. `kept` holds the color as the shader has it, for a frame
 * delay, whose reader has it so again.
 */
export type ColorStore = 'scaled' | 'apart' | 'kept';

/** `video_store`: a color clipped to 0..1 and scaled by its alpha. */
const STORE_HELPER = `fn video_store(c: vec4f) -> vec4f {
    let clipped = clamp(c, vec4f(0.0), vec4f(1.0));
    return vec4f(clipped.rgb * clipped.a, clipped.a);
}`;

/**
 * `video_store_scaled`: a color that is scaled by its alpha, clipped to 0..1. One
 * brighter than its alpha allows is dimmed to it, so no light is left where there
 * is no alpha.
 */
const STORE_SCALED_HELPER = `fn video_store_scaled(c: vec4f) -> vec4f {
    let clipped = clamp(c, vec4f(0.0), vec4f(1.0));
    let peak = video_peak(clipped);
    return vec4f(clipped.rgb * select(1.0, clipped.a / peak, peak > clipped.a), clipped.a);
}`;

/**
 * The WGSL of `color`, an expression, as a texture holds it. `isScaled` says
 * whether the shader has it scaled by its alpha, and `isFading` whether it is drawn
 * from a numbered picture. What the expression calls is added to `helpers`.
 */
export function storedColor(
    color: string,
    isScaled: boolean,
    isFading: boolean,
    store: ColorStore,
    helpers: Set<string>,
): string {
    if (!isScaled) {
        if (store !== 'scaled') {
            return `clamp(${color}, vec4f(0.0), vec4f(1.0))`;
        }
        helpers.add(STORE_HELPER);
        return `video_store(${color})`;
    }
    if (isFading) helpers.add(PEAK_HELPER).add(STORE_SCALED_HELPER);
    else helpers.add(CLIP_HELPER);
    const held = isFading
        ? `video_store_scaled(${color})`
        : `clamp(video_clip(${color}), vec4f(0.0), vec4f(1.0))`;
    if (store !== 'apart') return held;
    helpers.add(UNSCALE_HELPER);
    return `video_unscale(${held})`;
}
