import type {
    VideoCvSample,
    VideoGraph,
    VideoNode,
    VideoPass,
    VideoResource,
    VideoValue,
} from '../../../shared/video/videoGraph';
import type { StoredDelay } from './videoBuilderTypes';
import { checkDelays, checkTextures } from './videoLimits';

/** A signal to draw into a small target, for the editor or for `$v.toCV`. */
export interface VideoPreviewRequest {
    value: VideoValue;
    cv?: VideoCvSample;
}

/** What a patch wants drawn, out of all the nodes its calls made. */
interface PlanRequest {
    /** Every node of the patch, in dependency order. */
    nodes: readonly VideoNode[];
    screen: VideoValue | null;
    previews: readonly VideoPreviewRequest[];
    /** Each frame delay written, by key, in call order. */
    delays: ReadonlyMap<string, StoredDelay>;
}

/**
 * Splits a patch into the passes that draw it. Each pass has its own copy of
 * the nodes it reaches, so an edit to one leaves the others' shaders as they
 * are.
 *
 * A frame delay is stored once, by the first pass that reads it: the screen
 * claims before the pass that stores what only previews read. Every reader
 * samples the previous frame, whichever pass stored it. A delay nothing reads
 * is dropped.
 */
export function planPasses({
    delays: stored,
    nodes,
    previews,
    screen,
}: PlanRequest): Pick<VideoGraph, 'screen' | 'delays' | 'previews'> {
    const byId = new Map(nodes.map((node) => [node.id, node]));
    const owned = new Set<string>();

    /**
     * The nodes `roots` read, theirs included. `onDelay` hears of each frame
     * delay they read, and may answer with another value to follow.
     */
    const reach = (
        roots: VideoValue[],
        onDelay?: (key: string) => VideoValue | undefined,
    ): VideoNode[] => {
        const reached = new Set<string>();
        const queue = [...roots];
        for (const value of queue) {
            if (value.kind !== 'node' || reached.has(value.id)) continue;
            reached.add(value.id);
            const { inputs, resource } = byId.get(value.id)!;
            queue.push(...Object.values(inputs));
            if (resource?.kind === 'delay') {
                const input = onDelay?.(resource.key);
                if (input !== undefined) queue.push(input);
            }
        }
        return nodes.filter(({ id }) => reached.has(id));
    };

    /** The delays without an owner that `roots` read, directly or through one another. */
    const claim = (roots: VideoValue[]): VideoPass['delays'] => {
        const claimed: VideoPass['delays'] = [];
        reach(roots, (key) => {
            if (owned.has(key)) return undefined;
            const delay = stored.get(key);
            if (delay === undefined) {
                throw new Error(
                    '$v.buffer: a buffer is read but never written; give it a signal with .write(...)',
                );
            }
            owned.add(key);
            claimed.push({ input: delay.input, key });
            return delay.input;
        });
        return claimed;
    };

    const pass = (
        label: string,
        output: VideoValue | null,
        delays: VideoPass['delays'],
    ): VideoPass => {
        const drawn = [
            ...(output === null ? [] : [output]),
            ...delays.map(({ input }) => input),
        ];
        const made = { delays, label, nodes: reach(drawn), output };
        checkDelays(made, stored);
        checkTextures(made);
        return made;
    };

    const shown =
        screen === null ? null : pass('the picture', screen, claim([screen]));
    const unshown = claim(previews.map(({ value }) => value));
    return {
        delays:
            unshown.length === 0
                ? null
                : pass('a delay outside the picture', null, unshown),
        previews: previews.map(({ cv, value }) => ({
            pass: pass(cv === undefined ? 'a preview' : '$v.toCV', value, []),
            ...(cv !== undefined && { cv }),
        })),
        screen: shown,
    };
}

/** `pass` with each value and resource it reads passed through a function. */
export function mapPass(
    { delays, label, nodes, output }: VideoPass,
    value: (v: VideoValue) => VideoValue,
    resource: (r: VideoResource) => VideoResource,
): VideoPass {
    return {
        delays: delays.map(({ input, key }) => ({ input: value(input), key })),
        label,
        nodes: nodes.map((node) => ({
            ...node,
            inputs: Object.fromEntries(
                Object.entries(node.inputs).map(([k, v]) => [k, value(v)]),
            ),
            ...(node.resource !== undefined && {
                resource: resource(node.resource),
            }),
        })),
        output: output && value(output),
    };
}
