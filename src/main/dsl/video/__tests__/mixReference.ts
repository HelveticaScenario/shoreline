import type { VideoBlend, VideoLevels } from '@modular/core';

/**
 * What the video mixer should show, worked out on the CPU from the definition of
 * each option rather than from the compositor's shader.
 */

/** Red, green, blue and alpha, the color not scaled by the alpha. */
export type Rgba = readonly [number, number, number, number];
type Rgb = readonly [number, number, number];

/** A picture as the color of each pixel, `x` and `y` counted from the top left. */
export type Picture = (x: number, y: number) => Rgba;

export interface MixedTrack {
    blend: VideoBlend;
    levels: Required<VideoLevels>;
    picture: Picture;
}

const clip = (v: number) => Math.min(1, Math.max(0, v));

/** One channel of `s` over `b`, by the W3C compositing definitions where it has the blend. */
export function blendReference(name: VideoBlend, b: number, s: number): number {
    switch (name) {
        case 'normal':
            return s;
        case 'add':
            return b + s;
        case 'screen':
            return 1 - (1 - b) * (1 - s);
        case 'multiply':
            return b * s;
        case 'difference':
            return b > s ? b - s : s - b;
        case 'lighten':
            return b > s ? b : s;
        case 'darken':
            return b < s ? b : s;
        case 'overlay':
            return blendReference('hardLight', s, b);
        case 'hardLight':
            return s <= 0.5
                ? blendReference('multiply', b, 2 * s)
                : blendReference('screen', b, 2 * s - 1);
        case 'softLight': {
            if (s <= 0.5) return b - (1 - 2 * s) * b * (1 - b);
            const d =
                b <= 0.25 ? 16 * b ** 3 - 12 * b ** 2 + 4 * b : Math.sqrt(b);
            return b + (2 * s - 1) * (d - b);
        }
        case 'colorDodge':
            if (b === 0) return 0;
            return s === 1 ? 1 : Math.min(1, b / (1 - s));
        case 'colorBurn':
            if (b === 1) return 1;
            return s === 0 ? 0 : 1 - Math.min(1, (1 - b) / s);
    }
}

/** `rgb` with its hue turned by `turns` of the circle. */
function turned([r, g, b]: Rgb, turns: number): Rgb {
    const max = Math.max(r, g, b);
    const chroma = max - Math.min(r, g, b);
    if (chroma === 0) return [r, g, b];
    const sector =
        max === r
            ? (g - b) / chroma
            : max === g
              ? 2 + (b - r) / chroma
              : 4 + (r - g) / chroma;
    const hue = (((sector / 6 + turns) % 1) + 1) % 1;
    const channel = (n: number) => {
        const k = (n + hue * 6) % 6;
        return max - chroma * Math.max(0, Math.min(k, 4 - k, 1));
    };
    return [channel(5), channel(3), channel(1)];
}

/** Points along each axis of a pixel at which {@link placed} looks. */
const POINTS = 32;

/**
 * The picture of a track of `width` by `height` pixels at pixel `px`, `py` of
 * the frame, once it is placed and colored: the average, by area, of what the
 * pixel shows, counting nothing past the edge of the picture.
 */
function placed(
    { levels, picture }: MixedTrack,
    px: number,
    py: number,
    width: number,
    height: number,
): Rgba {
    const { hue, saturation, x, y, zoom } = levels;
    const texel = (tx: number, ty: number) =>
        picture(
            Math.min(width - 1, Math.max(0, tx)),
            Math.min(height - 1, Math.max(0, ty)),
        );
    const sum = [0, 0, 0, 0];
    for (let j = 0; j < POINTS; j++) {
        for (let i = 0; i < POINTS; i++) {
            const u =
                ((px + (i + 0.5) / POINTS) / width - 0.5 - x) / zoom + 0.5;
            const v =
                ((py + (j + 0.5) / POINTS) / height - 0.5 + y) / zoom + 0.5;
            if (!(u >= 0 && u < 1 && v >= 0 && v < 1)) continue;
            // Enlarged, a texel blends into the next. Otherwise each is a square.
            const [tx, ty] =
                zoom > 1
                    ? [u * width - 0.5, v * height - 0.5]
                    : [Math.floor(u * width), Math.floor(v * height)];
            const [left, top] = [Math.floor(tx), Math.floor(ty)];
            const [fx, fy] = [tx - left, ty - top];
            for (const [dx, dy, share] of [
                [0, 0, (1 - fx) * (1 - fy)],
                [1, 0, fx * (1 - fy)],
                [0, 1, (1 - fx) * fy],
                [1, 1, fx * fy],
            ]) {
                const [r, g, b, a] = texel(left + dx, top + dy);
                const light = a * share;
                sum[0] += r * light;
                sum[1] += g * light;
                sum[2] += b * light;
                sum[3] += light;
            }
        }
    }
    const [r, g, b, a] = sum;
    if (a === 0) return [0, 0, 0, 0];
    const color = turned([r / a, g / a, b / a], hue);
    const gray = 0.2125 * color[0] + 0.7154 * color[1] + 0.0721 * color[2];
    const [cr, cg, cb] = color.map((c) => clip(gray + (c - gray) * saturation));
    return [cr, cg, cb, a / POINTS ** 2];
}

/**
 * The pixel `px`, `py` of `tracks`, the lowest first, laid over `ground`, by the
 * W3C definition of a blend over a picture with an alpha. The color it gives is
 * scaled by its alpha.
 */
export function mixReference(
    tracks: readonly MixedTrack[],
    px: number,
    py: number,
    width: number,
    height: number,
    ground: Rgba = [0, 0, 0, 1],
): Rgba {
    let light: number[] = ground.slice(0, 3);
    let cover = ground[3];
    for (const track of tracks) {
        const [r, g, b, a] = placed(track, px, py, width, height);
        const alpha = a * track.levels.opacity;
        light = [r, g, b].map((s, k) => {
            const below = cover === 0 ? 0 : light[k] / cover;
            const mixed = blendReference(track.blend, below, s);
            return clip(
                light[k] * (1 - alpha) +
                    s * alpha * (1 - cover) +
                    mixed * alpha * cover,
            );
        });
        // Light that adds up needs an alpha that does.
        const twice = track.blend === 'add' ? 0 : cover * alpha;
        cover = clip(cover + alpha - twice);
    }
    return [light[0], light[1], light[2], cover];
}
