import type {
    VideoGraph,
    VideoNode,
    VideoPass,
    VideoValue,
} from '../../../shared/video/videoGraph';
import { VIDEO_MODULES } from './modules';
import type { VideoModuleDef } from './modules/types';

/**
 * The inputs whose colors `def` draws. What a module that reads an input at
 * coordinates of its own draws comes from that input alone, and any other color
 * only moves the coordinates.
 */
export const drawnInputs = ({ inputs, warped }: VideoModuleDef): string[] =>
    Object.keys(inputs).filter(
        (name) => inputs[name] === 'rgba' && (warped?.includes(name) ?? true),
    );

/** Whether a node cuts a shape out, color and alpha alike. */
const cutsOut = ({ kind, params }: VideoNode): boolean =>
    (kind === 'mask' || kind === 'luma') && params?.color !== 'keep';

/** The ids of the nodes of a patch whose color is scaled by its alpha. */
export interface ScaledColors {
    /**
     * All of them. A numbered picture, the name of a track and the mix of a group give
     * such a color, and so do `mask` and `luma` unless they keep the color. Whatever is
     * drawn from one is scaled too, through a frame delay as well. Its light is then what
     * the picture shows over black, so `$v.src(1).add(x)` adds to the light that is
     * there, a name fades with its track, and nothing darkens the soft edge of a shape.
     * The screen is opaque, where the two are the same.
     */
    scaled: ReadonlySet<string>;
    /**
     * Those drawn from a numbered picture, which cover less as they are darkened, so
     * that a loop fades to nothing.
     */
    fading: ReadonlySet<string>;
}

/** Finds the scaled colors of `graph`. */
export function scaledColors({
    delays,
    main,
    previews,
    tracks,
}: VideoGraph): ScaledColors {
    const passes: VideoPass[] = [...tracks, main, ...previews].flatMap(
        ({ pass }) => pass ?? [],
    );
    if (delays) passes.push(delays);
    const nodes = passes.flatMap((pass) => pass.nodes);
    const drawn = new Map(tracks.map(({ key, pass }) => [key, pass.output]));
    const stored = new Map(
        passes
            .flatMap((pass) => pass.delays)
            .map(({ input, key }) => [key, input]),
    );

    /** Whether `node` draws a color that is in `found`. */
    const draws = (
        { inputs, kind, resource }: VideoNode,
        found: ReadonlySet<string>,
    ): boolean => {
        const has = (value: VideoValue | null | undefined) =>
            value?.kind === 'node' && found.has(value.id);
        if (resource?.kind === 'picture') return resource.number > 0;
        if (resource?.kind === 'group') {
            return (
                found === scaled ||
                tracks.some(
                    ({ group, pass }) =>
                        group === resource.index && has(pass.output),
                )
            );
        }
        if (resource?.kind === 'delay') return has(stored.get(resource.key));
        if (resource?.kind === 'track') {
            return found === scaled || has(drawn.get(resource.key));
        }
        const def = VIDEO_MODULES[kind];
        return (
            def?.output === 'rgba' &&
            drawnInputs(def).some((name) => has(inputs[name]))
        );
    };
    const scaled = new Set(nodes.filter(cutsOut).map(({ id }) => id));
    const fading = new Set<string>();
    // A delay or a track can be read by nodes before those that draw it.
    let known: number;
    do {
        known = scaled.size + fading.size;
        for (const node of nodes) {
            if (draws(node, scaled)) scaled.add(node.id);
            if (draws(node, fading)) fading.add(node.id);
        }
    } while (scaled.size + fading.size > known);
    return { fading, scaled };
}
