import type { VideoBlend } from '@modular/core';
import {
    HSV_TO_RGB_WGSL,
    HUE_WGSL,
    RGB_TO_HSV_WGSL,
    SATURATE_WGSL,
} from '../../shared/video/colorWgsl';
import { MAX_VIDEO_TRACKS, VIDEO_BLENDS } from '../../shared/video/videoMix';
import type { TrackLook } from './stripStates';
import { CELL } from './StripSheet';

/**
 * What the screen is where none of its tracks shows. A numbered picture is
 * transparent there.
 */
export const GROUND = { a: 1, b: 0, g: 0, r: 0 } as const;

/**
 * How near to black or white a color counts as it, past what rounding leaves of
 * a color that several tracks and options have changed.
 */
const NEAR = 1e-5;

/**
 * Each blend as the color, per channel, of `s` laid over `b`, both opaque. A sum
 * past 1 is clipped only once it is mixed in by the alpha, so `add` adds its
 * full light.
 */
const BLENDS: Record<VideoBlend, string> = {
    normal: 's',
    add: 'b + s',
    screen: 'b + s - b * s',
    multiply: 'b * s',
    difference: 'abs(b - s)',
    lighten: 'max(b, s)',
    darken: 'min(b, s)',
    overlay: 'hard_light(s, b)',
    softLight: 'soft_light(b, s)',
    hardLight: 'hard_light(b, s)',
    colorDodge:
        'select(min(b / max(1.0 - s, NEAR), vec3f(1.0)), vec3f(0.0), b <= NEAR)',
    colorBurn:
        'select(1.0 - min((1.0 - b) / max(s, NEAR), vec3f(1.0)), vec3f(1.0), 1.0 - b <= NEAR)',
};

/**
 * Most samples a pixel takes along each axis of a picture smaller than the
 * frame. Each reads two texels, so a pixel sees every texel down to a zoom of
 * 1/32, where it spans 32 of them and can start inside one.
 */
const MAX_TAPS = 17;

/** Floats of the compositor's uniform before the first track. */
const MAIN_FLOATS = 4;

/** Floats each track takes in the compositor's uniform. */
const LOOK_FLOATS = 12;

/** Floats of the compositor's uniform. */
export const MIX_FLOATS = MAIN_FLOATS + LOOK_FLOATS * MAX_VIDEO_TRACKS;

/** The layer after the last of a stack. */
export const NO_LAYER = MAX_VIDEO_TRACKS;

/**
 * Writes the compositor's uniform: the opacity of the finished screen, and how
 * the track in each layer mixes. Returns the lowest layer that shows in each
 * stack.
 */
export function writeMix(
    uniform: Float32Array,
    looks: readonly TrackLook[],
    main: number,
): ReadonlyMap<number, number> {
    uniform[0] = main;
    const lowest = new Map<number, number>();
    for (let layer = looks.length - 1; layer >= 0; layer--) {
        const look = looks[layer];
        const { hue, name, saturation, shown, stack, x, y, zoom } = look;
        const blend = VIDEO_BLENDS.indexOf(look.blend);
        const above = lowest.get(stack) ?? NO_LAYER;
        uniform.set(
            [x, y, zoom, hue, saturation, blend, shown, name, above],
            MAIN_FLOATS + layer * LOOK_FLOATS,
        );
        if (shown > 0) lowest.set(stack, layer);
    }
    return lowest;
}

/**
 * `stack` lays the tracks of one finished picture, or of one group, over one
 * another. `finish` gives that as it is. `finish_screen` lays them over the ground,
 * and `show` does so as the screen shows it, faded by the main opacity. `fade` does
 * the same to a screen that is in a texture. `read` gives what a track's name reads, and
 * `cell` the picture that its strip shows. A layer holds its color already scaled
 * by its alpha, as every texture here does.
 */
export const COMPOSITOR_WGSL = /* wgsl */ `
/** How the track in one layer mixes. */
struct Look {
    /** How far the picture is moved, right and up, in frames. */
    offset: vec2f,
    zoom: f32,
    /** Turns. */
    hue: f32,
    saturation: f32,
    blend: f32,
    /** Its opacity in the stack. */
    shown: f32,
    /** The opacity of what its name reads. */
    name: f32,
    /** The next layer up that shows in its stack. */
    @size(16) above: f32,
}

struct Mix {
    /** The opacity of the finished screen. */
    @size(16) main: f32,
    looks: array<Look, ${MAX_VIDEO_TRACKS}>,
}

@group(0) @binding(0) var layers: texture_2d_array<f32>;
@group(0) @binding(1) var<uniform> mixed: Mix;
@group(0) @binding(2) var linear: sampler;
/** The screen that \`fade\` shows. */
@group(0) @binding(3) var screen: texture_2d<f32>;

const NEAR = vec3f(${NEAR});
const GROUND = vec4f(${GROUND.r}, ${GROUND.g}, ${GROUND.b}, ${GROUND.a});

struct Corner {
    @builtin(position) position: vec4f,
    /** The layer that \`read\` and \`cell\` give, or the lowest one of the stack to lay. */
    @location(0) @interpolate(flat) chosen: u32,
    /** The place in the target or the cell drawn, from 0 to 1, from the top left. */
    @location(1) place: vec2f,
}

@vertex
fn vs(@builtin(vertex_index) i: u32, @builtin(instance_index) chosen: u32) -> Corner {
    let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
    return Corner(vec4f(p * 2.0 - 1.0, 0.0, 1.0), chosen, vec2f(p.x, 1.0 - p.y));
}

${HSV_TO_RGB_WGSL}

${RGB_TO_HSV_WGSL}

${HUE_WGSL}

${SATURATE_WGSL}

/**
 * What a layer shows in the square of \`reach\` pixels around a point of the
 * frame once its picture is placed, its color still scaled by its alpha. It is
 * transparent past the edge of the picture.
 */
fn placed(layer: u32, pixel: vec2f, reach: f32) -> vec4f {
    let look = mixed.looks[layer];
    if (look.zoom == 1.0 && all(look.offset == vec2f(0.0)) && reach == 1.0) {
        return textureLoad(layers, vec2u(pixel), layer, 0);
    }
    let frame = vec2f(textureDimensions(layers));
    let size = frame * look.zoom;
    // The offset goes up, and pixels are counted from the top.
    let corner = frame * (0.5 + look.offset * vec2f(1.0, -1.0) - 0.5 * look.zoom);
    // The part of the square that the picture covers.
    let start = max(pixel - 0.5 * reach, corner);
    let covered = min(pixel + 0.5 * reach, corner + size) - start;
    if (any(covered <= vec2f(0.0))) {
        return vec4f(0.0);
    }
    // The average of the texels in that part, from low to high, each by how much
    // of it is inside. A part narrower than a texel is widened to one, which
    // blends an enlarged texel into the next.
    let span = covered / look.zoom;
    let middle = (start - corner) / look.zoom + 0.5 * span;
    let low = middle - 0.5 * max(span, vec2f(1.0));
    let high = middle + 0.5 * max(span, vec2f(1.0));
    // The linear filter reads two neighbours along each axis in one sample.
    let first = floor(low);
    let taps = clamp(ceil((high - first) / 2.0), vec2f(1.0), vec2f(${MAX_TAPS}.0));
    // Past MAX_TAPS the pairs lie apart, unevenly, since even steps could miss
    // a fine pattern.
    let step = max((high - first) / taps, vec2f(2.0));
    var sum = vec4f(0.0);
    var total = 0.0;
    for (var y = 0.0; y < taps.y; y += 1.0) {
        for (var x = 0.0; x < taps.x; x += 1.0) {
            let tap = vec2f(x, y);
            let pair = first + floor(tap * step + fract(tap * 0.618034) * (step - 2.0));
            let left = clamp(min(pair + 1.0, high) - max(pair, low), vec2f(0.0), vec2f(1.0));
            let right = clamp(min(pair + 2.0, high) - max(pair + 1.0, low), vec2f(0.0), vec2f(1.0));
            let both = max(left + right, vec2f(1.0e-6));
            let share = both.x * both.y;
            let texel = pair + 0.5 + right / both;
            sum += textureSampleLevel(layers, linear, texel / frame, layer, 0.0) * share;
            total += share;
        }
    }
    return sum / total * covered.x * covered.y / (reach * reach);
}

/**
 * The picture of the track in a layer, placed and colored, in the square of
 * \`reach\` pixels around a point of the frame. Its color is not scaled by its
 * alpha.
 */
fn track_picture(layer: u32, pixel: vec2f, reach: f32) -> vec4f {
    let look = mixed.looks[layer];
    let picture = placed(layer, pixel, reach);
    if (picture.a <= 0.0) {
        return vec4f(0.0);
    }
    var color = vec4f(min(picture.rgb / picture.a, vec3f(1.0)), picture.a);
    if (look.hue != 0.0) {
        color = video_hue(color, look.hue);
    }
    if (look.saturation != 1.0) {
        color = video_saturate(color, look.saturation);
    }
    return clamp(color, vec4f(0.0), vec4f(1.0));
}

fn hard_light(b: vec3f, s: vec3f) -> vec3f {
    return select(1.0 - 2.0 * (1.0 - b) * (1.0 - s), 2.0 * b * s, s <= vec3f(0.5));
}

fn soft_light(b: vec3f, s: vec3f) -> vec3f {
    let d = select(sqrt(b), ((16.0 * b - 12.0) * b + 4.0) * b, b <= vec3f(0.25));
    return select(
        b + (2.0 * s - 1.0) * (d - b),
        b - (1.0 - 2.0 * s) * b * (1.0 - b),
        s <= vec3f(0.5),
    );
}

/** The color of \`s\` over \`b\` where \`s\` is opaque. */
fn blended(blend: u32, b: vec3f, s: vec3f) -> vec3f {
    switch blend {
${VIDEO_BLENDS.map((name, k) => `        case ${k}u: { return ${BLENDS[name]}; }`).join('\n')}
        default: { return s; }
    }
}

@fragment
fn read(corner: Corner) -> @location(0) vec4f {
    let picture = track_picture(corner.chosen, corner.position.xy, 1.0);
    let alpha = picture.a * mixed.looks[corner.chosen].name;
    return vec4f(picture.rgb * alpha, alpha);
}

/** The whole frame of a track alone, over black, as large as a cell holds it. */
@fragment
fn cell(corner: Corner) -> @location(0) vec4f {
    let frame = vec2f(textureDimensions(layers));
    let size = vec2f(${CELL.width}.0, ${CELL.height}.0);
    let scale = frame / size;
    let reach = max(scale.x, scale.y);
    let pixel = 0.5 * frame + (corner.place - 0.5) * size * reach;
    if (any(pixel < vec2f(0.0)) || any(pixel >= frame)) {
        return vec4f(0.0, 0.0, 0.0, 1.0);
    }
    let picture = track_picture(corner.chosen, pixel, reach);
    return vec4f(picture.rgb * picture.a, 1.0);
}

/**
 * \`over\` laid on \`under\` with \`blend\`. The color of \`under\`, and of what
 * this gives, is scaled by its alpha. The blend shows where both are, and each
 * shows as it is where the other is not.
 */
fn laid_on(under: vec4f, over: vec4f, blend: u32) -> vec4f {
    var color = over.rgb;
    if (under.a > 0.0) {
        let below = min(under.rgb / under.a, vec3f(1.0));
        color = mix(color, blended(blend, below, over.rgb), under.a);
    }
    // The light of the two adds up with \`add\`, and so does what they cover.
    let twice = select(under.a * over.a, 0.0, blend == ${VIDEO_BLENDS.indexOf('add')}u);
    let light = under.rgb * (1.0 - over.a) + color * over.a;
    return min(vec4f(light, under.a + over.a - twice), vec4f(1.0));
}

/** The tracks from the layer \`lowest\` up that show in its stack, over \`ground\`. */
fn stack(lowest: u32, pixel: vec2f, ground: vec4f) -> vec4f {
    var under = ground;
    var layer = lowest;
    while (layer < ${NO_LAYER}u) {
        let look = mixed.looks[layer];
        let over = track_picture(layer, pixel, 1.0);
        under = laid_on(under, vec4f(over.rgb, over.a * look.shown), u32(look.blend));
        layer = u32(look.above);
    }
    return under;
}

@fragment
fn finish(corner: Corner) -> @location(0) vec4f {
    return stack(corner.chosen, corner.position.xy, vec4f(0.0));
}

@fragment
fn finish_screen(corner: Corner) -> @location(0) vec4f {
    return stack(corner.chosen, corner.position.xy, GROUND);
}

@fragment
fn show(corner: Corner) -> @location(0) vec4f {
    return vec4f(stack(corner.chosen, corner.position.xy, GROUND).rgb * mixed.main, 1.0);
}

@fragment
fn fade(corner: Corner) -> @location(0) vec4f {
    return vec4f(textureLoad(screen, vec2u(corner.position.xy), 0).rgb * mixed.main, 1.0);
}
`;
