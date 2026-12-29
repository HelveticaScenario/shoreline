import {
    MAX_FRAME_DELAYS,
    type VideoPass,
    type VideoResource,
} from '../../../shared/video/videoGraph';
import { lineSuffix } from '../captureSourceLocation';
import type { StoredDelay } from './videoBuilderTypes';

/** WebGPU's default `maxSampledTexturesPerShaderStage`, which the renderer does not raise. */
const MAX_SAMPLED_TEXTURES = 16;

/**
 * Most node evaluations a pixel may cost. A warped input re-evaluates its whole
 * sub-patch per sample, so nesting multiplies: blurring an oscillator twice
 * costs about 570 evaluations, and three times about 9000.
 */
const MAX_EVALUATIONS_PER_PIXEL = 2048;

/** What an error calls each kind of texture. */
const TEXTURE_NAMES: Record<VideoResource['kind'], string> = {
    delay: 'stored frame',
    group: 'mixed group',
    history: 'audio history',
    last: 'last frame',
    mix: 'finished screen',
    own: 'own last frame',
    picture: 'finished picture',
    source: 'source',
    scope: 'XY scope',
    track: 'track',
};

/**
 * Names the texture that holds `resource`. Resources of one name share a
 * binding, as every row of the audio history does.
 */
export function textureKey(resource: VideoResource): string {
    switch (resource.kind) {
        case 'history':
        case 'mix':
            return resource.kind;
        case 'picture':
            return `picture:${resource.number}`;
        case 'delay':
        case 'last':
        case 'own':
        case 'track':
            return `${resource.kind}:${resource.key}`;
        case 'group':
        case 'source':
        case 'scope':
            return `${resource.kind}:${resource.index}`;
    }
}

/**
 * Rejects a pass, called `label`, that stores more `delays` than WebGPU guarantees a
 * shader color targets. The error names the line of the first one past the limit,
 * in the call order of `stored`.
 */
export function checkDelays(
    label: string,
    delays: VideoPass['delays'],
    stored: ReadonlyMap<string, StoredDelay>,
): void {
    if (delays.length <= MAX_FRAME_DELAYS) return;
    const order = [...stored.keys()];
    const inCallOrder = delays
        .map(({ key }) => order.indexOf(key))
        .sort((a, b) => a - b);
    const { sourceLocation } = stored.get(
        order[inCallOrder[MAX_FRAME_DELAYS]],
    )!;
    throw new Error(
        `${label} stores ${delays.length} frames and can store at most ${MAX_FRAME_DELAYS}; each frame of a $v.frameDelay is one${lineSuffix(sourceLocation)}`,
    );
}

/** Rejects a pass that reads more textures than WebGPU guarantees a shader. */
export function checkTextures({ label, nodes }: VideoPass): void {
    const textures = new Map<string, VideoResource['kind']>();
    for (const { resource } of nodes) {
        if (resource) textures.set(textureKey(resource), resource.kind);
    }
    if (textures.size <= MAX_SAMPLED_TEXTURES) return;
    const kinds = [...textures.values()];
    const used = Object.entries(TEXTURE_NAMES).flatMap(([kind, name]) => {
        const count = kinds.filter((k) => k === kind).length;
        return count === 0 ? [] : [`${count} ${name}${count === 1 ? '' : 's'}`];
    });
    const listed =
        used.length === 1
            ? used[0]
            : `${used.slice(0, -1).join(', ')} and ${used.at(-1)}`;
    throw new Error(
        `${label} reads ${textures.size} textures and can read at most ${MAX_SAMPLED_TEXTURES}: ${listed}`,
    );
}

/** Rejects a pass that costs more evaluations per pixel than the GPU can draw in time. */
export function checkEvaluations(label: string, evaluations: number): void {
    if (evaluations <= MAX_EVALUATIONS_PER_PIXEL) return;
    throw new Error(
        `${label} costs ${evaluations} evaluations per pixel, more than the ${MAX_EVALUATIONS_PER_PIXEL} the GPU can draw in time; blur, bloom, edges and the warps re-evaluate their whole input at each coordinate they read, so nesting them multiplies the cost`,
    );
}
