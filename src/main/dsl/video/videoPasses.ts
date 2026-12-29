import {
    delayKeyFor,
    type VideoCvSample,
    type VideoGraph,
    type VideoLevelSignals,
    type VideoNode,
    type VideoPass,
    type VideoResource,
    type VideoValue,
} from '../../../shared/video/videoGraph';
import { orderedNodes, reachedNodes } from './nodeReads';
import { type NameRead, orderTracks, type ReadingTrack } from './trackOrder';
import type { StoredDelay } from './videoBuilderTypes';
import { checkDelays, checkTextures } from './videoLimits';

/** A signal to draw into a small target, for the editor or for `$v.toCV`. */
export interface VideoPreviewRequest {
    value: VideoValue;
    cv?: VideoCvSample;
    /** The binding the call is in. In a track's own line, it draws what the track reads. */
    binding: string | null;
}

/** A track of the video, whose picture lies over others of its number. */
interface PlannedTrack extends ReadingTrack {
    /** The number of the finished picture it shows in, through the groups around
     *  it; 0 is the screen. */
    picture: number;
    /** What it is, as errors about its pass name it. */
    label: string;
    signals: VideoLevelSignals;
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

/** The node module that reads the name of a track from each texture. */
const NAME_MODULES = {
    last: 'lastRead',
    own: 'ownRead',
    track: 'trackRead',
} as const;

/**
 * What `reader`, a track or null for anything else, draws from: how it reads each
 * name, and which store it reads each frame delay from.
 */
interface Reading {
    reader: string | null;
    nameRead: (key: string) => NameRead;
    /** The key of the store of the frame delay `key`. */
    delayKey: (key: string) => string;
}

/**
 * `pass` as `reading` has it. The pass of a track that reads names or frame delays
 * has nodes of its own. Another pass can have the same ones and read them from
 * another frame, or be outside a loop that this one is in.
 */
function readAs(
    pass: VideoPass,
    { delayKey, nameRead, reader }: Reading,
): VideoPass {
    const isOwn =
        reader !== null &&
        pass.nodes.some(({ resource }) =>
            ['track', 'delay'].includes(resource?.kind ?? ''),
        );
    if (!isOwn) return pass;
    const idOf = (id: string) => `${id}@${reader}`;
    const mapped = mapPass(
        pass,
        (value) =>
            value.kind === 'node' ? { ...value, id: idOf(value.id) } : value,
        (resource) => {
            switch (resource.kind) {
                case 'track':
                    return { ...resource, kind: nameRead(resource.key) };
                case 'delay':
                    return { ...resource, key: delayKey(resource.key) };
            }
            return resource;
        },
    );
    return {
        ...mapped,
        delays: mapped.delays.map(({ input, key }) => ({
            input,
            key: delayKey(key),
        })),
        nodes: mapped.nodes.map((node) => {
            const { id, kind, resource } = node;
            const isName = kind === NAME_MODULES.track;
            return {
                ...node,
                id: idOf(id),
                kind: isName
                    ? NAME_MODULES[resource!.kind as keyof typeof NAME_MODULES]
                    : kind,
            };
        }),
    };
}

/**
 * Splits a patch into the passes that draw it. Each pass has its own copy of
 * the nodes it reaches, in an order of its own, so an edit to one leaves the
 * others' shaders as they are.
 *
 * A frame delay is stored once, by the first pass that reads it: the tracks
 * claim in order, then the main function, then the pass that stores what only
 * previews read. Every reader samples the previous frame, whichever pass stored
 * it. A delay nothing reads is dropped. One whose picture names a track that is in a
 * loop with its reader is stored apart for that reader, so that a loop and what is
 * outside it change nothing in each other.
 *
 * A track's name and the mix of a group are of this frame, except in a loop of
 * tracks that read each other, where {@link orderTracks} says which names are of
 * the previous one. `$v.src` always reads the previous frame, so it never makes a
 * loop.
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
    const { drawOrder, inLoop, nameRead } = orderTracks(tracks, byId, stored);
    /** The tracks named in what each delay stores, through others too. */
    const namesIn = new Map(
        Array.from(stored, ([key, { input }]) => {
            const reached = reachedNodes(
                [input],
                byId,
                (inner) => stored.get(inner)?.input,
            );
            const names = Array.from(reached, (id) => byId.get(id)!.resource)
                .filter((resource) => resource?.kind === 'track')
                .map((resource) => resource.key);
            return [key, names];
        }),
    );
    const keys = new Set(tracks.map(({ key }) => key));
    /** What the line `binding` draws from; only that of a track is in a loop. */
    const readingOf = (binding: string | null): Reading => {
        const reader = binding !== null && keys.has(binding) ? binding : null;
        return {
            delayKey: (key) =>
                namesIn.get(key)!.some((name) => inLoop(reader, name))
                    ? delayKeyFor(key, reader!)
                    : key,
            nameRead: (key) => nameRead(reader, key),
            reader,
        };
    };
    const owned = new Set<string>();

    /** The delays without an owner that `root` reads, directly or through one another. */
    const claim = (
        root: VideoValue,
        { delayKey }: Reading,
    ): VideoPass['delays'] => {
        const claimed: VideoPass['delays'] = [];
        reachedNodes([root], byId, (key) => {
            const store = delayKey(key);
            if (owned.has(store)) return undefined;
            const { input } = stored.get(key)!;
            owned.add(store);
            claimed.push({ input, key });
            return input;
        });
        return claimed;
    };

    /** The pass that draws `output` and stores `delays`, before any reading. */
    const plain = (
        label: string,
        output: VideoValue | null,
        delays: VideoPass['delays'],
    ): VideoPass => {
        const drawn = [
            ...(output === null ? [] : [output]),
            ...delays.map(({ input }) => input),
        ];
        return { delays, label, nodes: orderedNodes(drawn, byId), output };
    };

    /** The pass that draws `output` as the line `binding` and stores what it claims. */
    const pass = (
        label: string,
        output: VideoValue,
        binding: string | null = null,
        stores = true,
    ): VideoPass => {
        const reading = readingOf(binding);
        const claimed = stores ? claim(output, reading) : [];
        const drawn = plain(label, output, claimed);
        checkDelays(label, claimed, stored);
        const made = readAs(drawn, reading);
        checkTextures(made);
        return made;
    };

    const layers = tracks.map((track) => {
        const { group, key, label, picture, signals, value } = track;
        return {
            key,
            pass: pass(label, value, key),
            picture,
            signals,
            ...(group !== undefined && { group }),
        };
    });
    const mainPass = main && pass('$v.setEndOfChainCb', main);

    /** The pass that stores what only previews read, each as the line it is in. */
    const unshown = (): VideoPass | null => {
        const label = 'a delay outside any track';
        const parts = previews.map(({ binding, value }) => {
            const reading = readingOf(binding);
            const claimed = claim(value, reading);
            return {
                claimed,
                made: readAs(plain(label, null, claimed), reading),
            };
        });
        const claimed = parts.flatMap((part) => part.claimed);
        if (claimed.length === 0) return null;
        checkDelays(label, claimed, stored);
        const made: VideoPass = {
            delays: parts.flatMap((part) => part.made.delays),
            label,
            nodes: [
                ...new Map(
                    parts
                        .flatMap((part) => part.made.nodes)
                        .map((node) => [node.id, node]),
                ).values(),
            ],
            output: null,
        };
        checkTextures(made);
        return made;
    };
    return {
        delays: unshown(),
        previews: previews.map(({ binding, cv, value }) => ({
            pass: pass(
                cv === undefined ? 'a preview' : '$v.toCV',
                value,
                binding,
                false,
            ),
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
