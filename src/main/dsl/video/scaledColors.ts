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
     * Those drawn from a numbered picture, or from a name that a loop of tracks reads,
     * which cover less as they are darkened, so that the loop fades to nothing.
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

    /** The nodes whose colors `node` draws, through any texture between them. */
    const sources = ({ inputs, kind, resource }: VideoNode): string[] => {
        const values = (): (VideoValue | null | undefined)[] => {
            switch (resource?.kind) {
                case 'delay':
                    return [stored.get(resource.key)];
                case 'track':
                case 'last':
                case 'own':
                    return [drawn.get(resource.key)];
                case 'group':
                    return tracks
                        .filter(({ group }) => group === resource.index)
                        .map(({ pass }) => pass.output);
            }
            const def = VIDEO_MODULES[kind];
            return def?.output === 'rgba'
                ? drawnInputs(def).map((name) => inputs[name])
                : [];
        };
        return values().flatMap((value) =>
            value?.kind === 'node' ? [value.id] : [],
        );
    };
    /** The nodes that read each node drawn, and those that use it for anything. */
    const drawers = new Map<string, string[]>();
    const users = new Map<string, string[]>();
    const link = (to: Map<string, string[]>, id: string, reader: string) =>
        to.set(id, [...(to.get(id) ?? []), reader]);
    for (const node of nodes) {
        const from = sources(node);
        for (const id of from) link(drawers, id, node.id);
        const used = Object.values(node.inputs).flatMap((value) =>
            value.kind === 'node' ? [value.id] : [],
        );
        for (const id of new Set([...from, ...used])) link(users, id, node.id);
    }
    /** The nodes `seeds`, and all that `readers` leads to from them. */
    const spread = (
        seeds: readonly VideoNode[],
        readers = drawers,
    ): ReadonlySet<string> => {
        const found = new Set(seeds.map(({ id }) => id));
        for (const id of found) {
            for (const reader of readers.get(id) ?? []) found.add(reader);
        }
        return found;
    };

    const isNumbered = ({ resource }: VideoNode) =>
        resource?.kind === 'picture' && resource.number > 0;
    const isName = ({ resource }: VideoNode) =>
        ['last', 'own', 'track'].includes(resource?.kind ?? '');
    /** Whether `node` is the name of a track whose picture depends on it in any way. */
    const isLooped = (node: VideoNode) => {
        if (!isName(node)) return false;
        const outputs = new Set(sources(node));
        return !spread([node], users).isDisjointFrom(outputs);
    };
    const holdsScaled = (node: VideoNode) =>
        isName(node) || node.resource?.kind === 'group';
    return {
        fading: spread(
            nodes.filter((node) => isNumbered(node) || isLooped(node)),
        ),
        scaled: spread(
            nodes.filter(
                (node) =>
                    cutsOut(node) || isNumbered(node) || holdsScaled(node),
            ),
        ),
    };
}
