import type { PatchLocation } from '@shoreline/lang';
import type {
    VideoCvSample,
    VideoGraph,
    VideoLevelSignals,
    VideoNode,
    VideoPass,
    VideoResource,
    VideoValue,
} from '../../../shared/video/videoGraph';
import { MAX_PICTURE } from '../../../shared/video/videoMix';
import { lineSuffix } from '../captureSourceLocation';
import type { StoredDelay } from './videoBuilderTypes';
import { checkDelays, checkTextures } from './videoLimits';

/** A signal to draw into a small target, for the editor or for `$v.toCV`. */
export interface VideoPreviewRequest {
    value: VideoValue;
    cv?: VideoCvSample;
}

/** A track of the video, whose picture lies over others of its number. */
interface PlannedTrack {
    key: string;
    /** The number of the finished picture it shows in, through the groups around
     *  it; 0 is the screen. */
    picture: number;
    /** The group whose mix it is laid into, if any. */
    group?: number;
    /** What it is, as errors about its pass name it. */
    label: string;
    location?: PatchLocation;
    signals: VideoLevelSignals;
    value: VideoValue;
}

/** What a patch wants drawn, out of all the nodes its calls made. */
interface PlanRequest {
    /** Every node of the patch, in dependency order. */
    nodes: readonly VideoNode[];
    /** The lowest first. */
    tracks: readonly PlannedTrack[];
    /** What the main function makes of the screen, or null without one. */
    main: VideoValue | null;
    previews: readonly VideoPreviewRequest[];
    /** Each frame delay written, by key, in call order. */
    delays: ReadonlyMap<string, StoredDelay>;
}

/**
 * The ids of the nodes that `roots` read, theirs included. `onDelay` hears of
 * each frame delay they read, and may answer with another value to follow.
 */
function reachedNodes(
    roots: readonly VideoValue[],
    byId: ReadonlyMap<string, VideoNode>,
    onDelay?: (key: string) => VideoValue | undefined,
): ReadonlySet<string> {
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
    return reached;
}

/**
 * The nodes that `roots` read, theirs included, each after those it reads. Their
 * order follows from `roots` alone, whatever else the patch draws.
 */
function orderedNodes(
    roots: readonly VideoValue[],
    byId: ReadonlyMap<string, VideoNode>,
): VideoNode[] {
    const ordered = new Set<VideoNode>();
    const nodeOf = (value: VideoValue) =>
        value.kind === 'node' ? byId.get(value.id)! : null;
    for (const root of roots) {
        const open = [nodeOf(root)];
        while (open.length > 0) {
            const node = open.at(-1);
            const unread = Object.values(node?.inputs ?? {})
                .map(nodeOf)
                .find((input) => input && !ordered.has(input));
            if (unread) {
                open.push(unread);
                continue;
            }
            if (node) ordered.add(node);
            open.pop();
        }
    }
    return [...ordered];
}

/** The lowest number of a picture that none of `tracks` plays into, or 1. */
function freeNumber(tracks: readonly PlannedTrack[]): number {
    const taken = new Set(tracks.map(({ picture }) => picture));
    let number = 1;
    while (taken.has(number)) number += 1;
    return number > MAX_PICTURE ? 1 : number;
}

/** A track of a loop. */
interface LoopedTrack extends PlannedTrack {
    /** Whether the track before it in the loop reads it by name, and not only in
     *  the mix of its group. */
    isNamed: boolean;
}

/**
 * The error for `loop`, those of `tracks` that read one another in a circle, in
 * line order.
 */
function loopMessage(
    loop: readonly LoopedTrack[],
    tracks: readonly PlannedTrack[],
): string {
    const names = loop.map(({ key, location }) => key + lineSuffix(location));
    const circle =
        names.length === 1
            ? `${names[0]} reads itself`
            : `${names.slice(0, -1).join(', ')} and ${names.at(-1)} read each other`;
    const named = loop.filter(({ isNamed }) => isNamed);
    const reads =
        named.length < loop.length
            ? `${circle}, as a group reads what plays into it`
            : circle;
    const alone = named.filter(({ group }) => group === undefined);
    const numbered = alone.find(({ picture }) => picture > 0);
    const replaced = numbered ?? alone[0] ?? named[0];
    if (replaced === undefined) return `${reads}.`;
    const { group, key } = replaced;
    const number = numbered?.picture ?? freeNumber(tracks);
    const read = `read $v.src(${number}) in place of ${key}`;
    let advice = read;
    if (group !== undefined) {
        advice = `add a track that keeps it, as in \`${key}_last$${number}: ${key}\`, and ${read}`;
    } else if (!numbered) {
        advice = `end a label in a number, as in \`${key}$${number}:\`, ${read}, and show $v.src(${number}) in another track`;
    }
    return `${reads}. To build on the previous frame, ${advice}.`;
}

/**
 * The index of each of `tracks`, after those of the tracks it reads, by name or
 * in the mix of a group. What a frame delay stores counts as read by every track
 * that reads the delay, whichever track stores it, so whether tracks make a loop
 * does not depend on the order of their lines.
 */
function orderTracks(
    tracks: readonly PlannedTrack[],
    byId: ReadonlyMap<string, VideoNode>,
    stored: ReadonlyMap<string, StoredDelay>,
): number[] {
    /** The tracks that each one reads, in line order, and whether it does by name. */
    const reads = tracks.map(({ value }) => {
        const reached = reachedNodes(
            [value],
            byId,
            (key) => stored.get(key)?.input,
        );
        const names = new Set<string>();
        const groups = new Set<number | undefined>();
        for (const id of reached) {
            const { resource } = byId.get(id)!;
            if (resource?.kind === 'track') names.add(resource.key);
            if (resource?.kind === 'group') groups.add(resource.index);
        }
        return new Map(
            tracks.flatMap(({ group, key }, index): [number, boolean][] =>
                names.has(key) || groups.has(group)
                    ? [[index, names.has(key)]]
                    : [],
            ),
        );
    });
    const order = new Set<number>();
    const visit = (index: number, readers: readonly number[]): void => {
        if (order.has(index)) return;
        const start = readers.indexOf(index);
        if (start >= 0) {
            const loop = readers
                .slice(start)
                .map((k, at, path) => ({
                    index: k,
                    isNamed: reads[path.at(at - 1)!].get(k)!,
                    ...tracks[k],
                }))
                .sort((a, b) => a.index - b.index);
            throw new Error(loopMessage(loop, tracks));
        }
        const inner = [...readers, index];
        for (const read of reads[index].keys()) visit(read, inner);
        order.add(index);
    };
    tracks.forEach((_, index) => visit(index, []));
    return [...order];
}

/**
 * Splits a patch into the passes that draw it. Each pass has its own copy of
 * the nodes it reaches, in an order of its own, so an edit to one leaves the
 * others' shaders as they are.
 *
 * A frame delay is stored once, by the first pass that reads it: the tracks
 * claim in order, then the main function, then the pass that stores what only
 * previews read. Every reader samples the previous frame, whichever pass stored
 * it. A delay nothing reads is dropped.
 *
 * A track's name and the mix of a group are of this frame, so tracks that read
 * each other in a loop are an error. `$v.src` reads the previous frame, so it
 * never makes a loop.
 */
export function planPasses({
    delays: stored,
    main,
    nodes,
    previews,
    tracks,
}: PlanRequest): Pick<
    VideoGraph,
    'tracks' | 'drawOrder' | 'delays' | 'previews'
> & { main: VideoPass | null } {
    const byId = new Map(nodes.map((node) => [node.id, node]));
    const drawOrder = orderTracks(tracks, byId, stored);
    const owned = new Set<string>();

    /** The delays without an owner that `roots` read, directly or through one another. */
    const claim = (roots: VideoValue[]): VideoPass['delays'] => {
        const claimed: VideoPass['delays'] = [];
        reachedNodes(roots, byId, (key) => {
            if (owned.has(key)) return undefined;
            const { input } = stored.get(key)!;
            owned.add(key);
            claimed.push({ input, key });
            return input;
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
        const made = {
            delays,
            label,
            nodes: orderedNodes(drawn, byId),
            output,
        };
        checkDelays(made, stored);
        checkTextures(made);
        return made;
    };

    const layers = tracks.map((track) => {
        const { group, key, label, picture, signals, value } = track;
        return {
            key,
            pass: pass(label, value, claim([value])),
            picture,
            signals,
            ...(group !== undefined && { group }),
        };
    });
    const mainPass = main && pass('$v.setEndOfChainCb', main, claim([main]));
    const unshown = claim(previews.map(({ value }) => value));
    return {
        delays:
            unshown.length === 0
                ? null
                : pass('a delay outside any track', null, unshown),
        previews: previews.map(({ cv, value }) => ({
            pass: pass(cv === undefined ? 'a preview' : '$v.toCV', value, []),
            ...(cv !== undefined && { cv }),
        })),
        drawOrder,
        main: mainPass,
        tracks: layers,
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
