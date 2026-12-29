import type { PatchLocation } from '@shoreline/lang';
import type {
    VideoNode,
    VideoResource,
    VideoValue,
} from '../../../shared/video/videoGraph';
import { lineSuffix } from '../captureSourceLocation';
import { reachedNodes } from './nodeReads';
import type { StoredDelay } from './videoBuilderTypes';

/** What the order of the tracks depends on. */
export interface ReadingTrack {
    key: string;
    /** The group whose mix it is laid into, if any. */
    group?: number;
    /** The group it shows, for a track that is one. */
    shows?: { readonly index: number };
    location?: PatchLocation;
    value: VideoValue;
}

/** How the name of a track is read: which texture holds what it gives. */
export type NameRead = Extract<VideoResource['kind'], 'track' | 'own' | 'last'>;

interface TrackOrder {
    /** The index of every track, each after those whose picture of this frame it reads. */
    drawOrder: number[];
    /** How `reader`, a track or null for anything else, reads the name of the track `key`. */
    nameRead: (reader: string | null, key: string) => NameRead;
    /**
     * Whether `reader`, a track or null for anything else, is the track `key` or in a
     * loop with it.
     */
    inLoop: (reader: string | null, key: string) => boolean;
}

/** The tracks that one track reads, by index, in line order. */
interface Reads {
    named: number[];
    /** Those whose group's mix it reads. */
    mixed: number[];
}

/**
 * What each of `tracks` reads. What a frame delay stores counts as read by every
 * track that reads the delay, whichever track stores it, so whether tracks make a
 * loop does not depend on the order of their lines.
 */
function readsOf(
    tracks: readonly ReadingTrack[],
    byId: ReadonlyMap<string, VideoNode>,
    stored: ReadonlyMap<string, StoredDelay>,
): Reads[] {
    return tracks.map(({ value }) => {
        const names = new Set<string>();
        const groups = new Set<number | undefined>();
        const reached = reachedNodes(
            [value],
            byId,
            (key) => stored.get(key)?.input,
        );
        for (const id of reached) {
            const { resource } = byId.get(id)!;
            if (resource?.kind === 'track') names.add(resource.key);
            if (resource?.kind === 'group') groups.add(resource.index);
        }
        const indices = tracks.keys().toArray();
        return {
            mixed: indices.filter((k) => groups.has(tracks[k].group)),
            named: indices.filter((k) => names.has(tracks[k].key)),
        };
    });
}

/** The error for the mix of a group that plays into itself through `loop`. */
function mixLoopMessage(loop: readonly ReadingTrack[]): string {
    const names = loop.map(({ key, location }) => key + lineSuffix(location));
    const [circle, verb] =
        names.length === 1
            ? [names[0], 'reads itself']
            : [
                  `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`,
                  'read each other',
              ];
    return `${circle} ${verb} in the mix of a group. To build on the last frame, read the group by the name of its track.`;
}

/** Rejects tracks that read the mix of a group which plays into itself. */
function checkMixes(
    tracks: readonly ReadingTrack[],
    reads: readonly Reads[],
): void {
    const checked = new Set<number>();
    const visit = (index: number, readers: readonly number[]): void => {
        const start = readers.indexOf(index);
        if (start >= 0) {
            const loop = readers.slice(start).sort((a, b) => a - b);
            throw new Error(mixLoopMessage(loop.map((k) => tracks[k])));
        }
        if (checked.has(index)) return;
        for (const k of reads[index].mixed) visit(k, [...readers, index]);
        checked.add(index);
    };
    tracks.forEach((_, index) => visit(index, []));
}

/**
 * The place of each track among all, by its line. A group, and any track that reads
 * its mix, comes right after the last track in it.
 */
function placesOf(
    tracks: readonly ReadingTrack[],
    reads: readonly Reads[],
): number[] {
    interface Place {
        line: number;
        /** How many mixes lie within one another in what it reads. */
        depth: number;
    }
    const places = new Map<number, Place>();
    const visit = (index: number, readers: readonly number[]): Place => {
        const known = places.get(index);
        if (known) return known;
        const path = [...readers, index];
        const { mixed } = reads[index];
        const { shows } = tracks[index];
        const inside = tracks
            .keys()
            .filter(
                (k) =>
                    !path.includes(k) &&
                    (mixed.includes(k) ||
                        (shows !== undefined &&
                            tracks[k].group === shows.index)),
            );
        const inner = Array.from(inside, (k) => visit(k, path));
        const place = {
            depth: Math.max(0, ...inner.map(({ depth }) => depth + 1)),
            line: Math.max(index, ...inner.map(({ line }) => line)),
        };
        places.set(index, place);
        return place;
    };
    const sorted = tracks
        .map((_, index) => ({ index, ...visit(index, []) }))
        .sort((a, b) => a.line - b.line || a.depth - b.depth);
    const ranks = new Array<number>(tracks.length);
    sorted.forEach(({ index }, rank) => (ranks[index] = rank));
    return ranks;
}

/** What each track reads, directly or through others. */
function reachOf(reads: readonly Reads[]): ReadonlySet<number>[] {
    return reads.map((_, from) => {
        const reached = new Set<number>();
        const queue = [from];
        for (const index of queue) {
            const { mixed, named } = reads[index];
            for (const read of [...named, ...mixed]) {
                if (reached.has(read)) continue;
                reached.add(read);
                queue.push(read);
            }
        }
        return reached;
    });
}

/**
 * Finds the order that draws each of `tracks` after those it reads. In a loop of
 * tracks that read one another, a track reads those above it on this frame, and
 * those below it on the last one. A group counts as below the tracks in it, whose
 * mix is always that of this frame. A track that reads its own name gets its own
 * picture of the last frame.
 */
export function orderTracks(
    tracks: readonly ReadingTrack[],
    byId: ReadonlyMap<string, VideoNode>,
    stored: ReadonlyMap<string, StoredDelay>,
): TrackOrder {
    const reads = readsOf(tracks, byId, stored);
    checkMixes(tracks, reads);
    const places = placesOf(tracks, reads);
    const reach = reachOf(reads);
    const readEachOther = (one: number, other: number) =>
        reach[one].has(other) && reach[other].has(one);
    const isLate = (reader: number, read: number) =>
        readEachOther(reader, read) && places[read] >= places[reader];

    const order = new Set<number>();
    const visit = (index: number): void => {
        if (order.has(index)) return;
        const { mixed, named } = reads[index];
        const first = [...named, ...mixed]
            .filter((read) => !isLate(index, read))
            .sort((a, b) => a - b);
        first.forEach(visit);
        order.add(index);
    };
    tracks.forEach((_, index) => visit(index));

    const indices = new Map(tracks.map(({ key }, index) => [key, index]));
    const indexOf = (key: string) => indices.get(key)!;
    return {
        drawOrder: [...order],
        inLoop: (reader, key) =>
            reader !== null &&
            (reader === key || readEachOther(indexOf(reader), indexOf(key))),
        nameRead: (reader, key) => {
            if (reader === key) return 'own';
            const isLast =
                reader !== null && isLate(indexOf(reader), indexOf(key));
            return isLast ? 'last' : 'track';
        },
    };
}
