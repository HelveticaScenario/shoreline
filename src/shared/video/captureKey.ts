/**
 * Capture key mode: the performance window draws the code over a solid key
 * color, with a calibration strip in its bottom-left corner, so a performer
 * whose screen reaches another Shoreline through a capture card can be keyed
 * there by `$v.unkey`. The strip is drawn by the sender and read back by the
 * receiver, so this layout is the contract between the two.
 */

/**
 * The key color, as red, green and blue from 0 to 1: pure green, far from the
 * backing and every token color of the theme, and the brightest primary, so
 * it survives the coarse color resolution of compressed capture.
 */
export const CAPTURE_KEY_RGB = [0, 1, 0] as const;

/** The patches of the calibration strip, from left to right. */
export const CAPTURE_STRIP_PATCHES = [
    /** The key color alone. */
    'key',
    /** The backing color, opaque. */
    'backing',
    /** The backing at half opacity over the key, which shows how the capture bends levels between the two. */
    'half',
    /** The backing at the code's current opacity over the key. */
    'code',
] as const;

/** Width of one patch as a fraction of the frame's width. */
export const CAPTURE_PATCH_WIDTH = 1 / 64;

/** Height of the strip as a fraction of the frame's height. */
export const CAPTURE_PATCH_HEIGHT = 1 / 36;

/**
 * The center of patch `name` in frame coordinates, 0 to 1 with y rising from
 * the bottom edge.
 */
export function capturePatchCenter(
    name: (typeof CAPTURE_STRIP_PATCHES)[number],
): [number, number] {
    const index = CAPTURE_STRIP_PATCHES.indexOf(name);
    return [(index + 0.5) * CAPTURE_PATCH_WIDTH, 0.5 * CAPTURE_PATCH_HEIGHT];
}
