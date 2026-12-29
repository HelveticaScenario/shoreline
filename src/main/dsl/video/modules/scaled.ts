import { CLIP_HELPER, LUMA_HELPER, PEAK_HELPER, UNSCALE_HELPER } from './rgba';
import type { VideoModuleDef } from './types';

/*
 * What modules make of a color that is scaled by its alpha, as that of a numbered
 * picture or a mask is. `scaledColors.ts` says which colors are.
 */

/** `video_scale`: a color scaled by its alpha. */
const SCALE_HELPER = `fn video_scale(c: vec4f) -> vec4f {
    return vec4f(c.rgb * clamp(c.a, 0.0, 1.0), c.a);
}`;

/**
 * `video_fade`: `made`, the color a module made of `given`, scaled by its alpha
 * and covering less where it is darker. It keeps as much cover as the brightest
 * channel or the whole light, whichever kept more, so washing a color out
 * does not uncover it. Black has no light to go by, and keeps what `white`, the
 * module's answer to white, does.
 */
const FADE_HELPER = `fn video_fade(given: vec4f, made: vec4f, white: vec4f) -> vec4f {
    let before = video_peak(given);
    let after = video_peak(made);
    var kept = max(video_peak(white), after);
    if (before > 0.0) {
        kept = max(after / before, video_luma(max(made, vec4f(0.0))) / video_luma(max(given, vec4f(0.0))));
    }
    return vec4f(video_scale(made).rgb, made.a * clamp(kept, 0.0, 1.0));
}`;

/** The helpers and the expression of a module. */
type Form = Required<VideoModuleDef>['scaled'];

/**
 * The color `name` with its scaling taken out. Under a soft edge the division can
 * round a flat color to just below a step, as `posterize` or `wrap` cut it, so it is
 * raised by more than it can lose.
 */
const flat = (name: string) =>
    `video_unscale(${name}) * vec4f(vec3f(select(1.0, 1.000001, ${name}.a < 1.0)), 1.0)`;

/**
 * The form of `def`, the module `kind` with `params`, whose color is scaled, or
 * null where its own does. `scaled` names the inputs it draws that are scaled, and
 * `fading` those of them that are drawn from a numbered picture.
 */
export function scaledForm(
    kind: string,
    def: VideoModuleDef,
    scaled: readonly string[],
    fading: readonly string[],
    params: Record<string, string>,
): Form | null {
    const helpers =
        typeof def.helpers === 'function'
            ? def.helpers(params)
            : (def.helpers ?? []);
    // Beside a mask, what is not scaled yet counts by its alpha too.
    const own: VideoModuleDef['scaled'] =
        def.combines && fading.length === 0
            ? { emit: (args, at) => def.emit(args, params, at), helpers }
            : def.scaled;
    if (own) {
        const clips = (name: string) =>
            name === own.top && scaled.includes(name) && !fading.includes(name);
        return {
            emit: (args, resource) =>
                own.emit(
                    Object.fromEntries(
                        Object.entries(args).map(([name, color]) => [
                            name,
                            clips(name)
                                ? `video_clip(${color})`
                                : scaled.includes(name) ||
                                    def.inputs[name] === 'number'
                                  ? color
                                  : `video_scale(${color})`,
                        ]),
                    ),
                    resource,
                ),
            helpers: [
                SCALE_HELPER,
                ...own.helpers,
                ...(scaled.some(clips) ? [CLIP_HELPER] : []),
            ],
        };
    }
    if (def.resource || def.warped || def.combines) return null;
    // What the color covers goes by the light that the first of these loses.
    const goesBy = def.fadesAs ? scaled : fading;
    const [from] = def.fades ? goesBy : [];
    const keeping = scaled.filter((name) => !goesBy.includes(name));
    // A function of its own reads each input once, however often it uses it.
    const names = Object.keys(def.inputs);
    const same = Object.fromEntries(names.map((name) => [name, name]));
    const made = (args: Record<string, string>) =>
        def.emit(args, params, { row: 0, texture: '' });
    const declared = names.map((name) =>
        def.inputs[name] === 'rgba'
            ? `${scaled.includes(name) ? `${name}_scaled` : name}: vec4f`
            : `${name}: f32`,
    );
    const apart = scaled.map(
        (name) =>
            `    let ${name} = ${keeping.includes(name) ? flat(`${name}_scaled`) : `video_unscale(${name}_scaled)`};\n`,
    );
    const result = from
        ? `video_fade(${from}, ${made(same)}, ${made({ ...same, [from]: 'vec4f(1.0)' })})`
        : `video_scale(${made(same)})`;
    const fn = [
        'video',
        def.fadesAs ?? kind,
        ...Object.values(params),
        ...(scaled.length > 0 ? ['of', ...scaled] : []),
        ...(keeping.length > 0 ? ['keeping', ...keeping] : []),
    ].join('_');
    return {
        emit: (args) =>
            `${fn}(${['uv', ...names.map((name) => args[name])].join(', ')})`,
        helpers: [
            ...helpers,
            UNSCALE_HELPER,
            SCALE_HELPER,
            ...(from ? [LUMA_HELPER, PEAK_HELPER, FADE_HELPER] : []),
            `fn ${fn}(uv: vec2f, ${declared.join(', ')}) -> vec4f {
${apart.join('')}    return ${result};
}`,
        ],
    };
}
