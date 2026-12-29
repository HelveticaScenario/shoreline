/** What a track is, when it is not a plain sound. */
export type TrackValueKind = 'bus' | 'group' | 'video';

/**
 * What a value can be, however it ends: a set of the bits below. It is empty
 * for a value that so far leads only to itself.
 */
export type Kinds = number;

/** A sound that the DSL surely makes. */
export const SOUND = 1;
export const VIDEO = 2;
export const BUS = 4;
export const GROUP = 8;
/** A value that cannot be told: a sound, or any other. */
export const UNTOLD = 16;
/** A group of pictures, whose track is a picture. */
export const PICTURE_GROUP = 32;

/** The kind of a value that can be nothing else. */
const ONLY: ReadonlyMap<Kinds, TrackValueKind> = new Map([
    [BUS, 'bus'],
    [GROUP, 'group'],
    [VIDEO, 'video'],
    [PICTURE_GROUP, 'video'],
    [VIDEO | PICTURE_GROUP, 'video'],
]);

/** What a value that is one of several, each of `kinds`, can be. */
export const anyOf = (kinds: readonly Kinds[]): Kinds =>
    kinds.length > 0 ? kinds.reduce((some, other) => some | other) : UNTOLD;

/** `kinds`, with a bus or a group as its sound, and a group of pictures as a picture. */
export const pictureOrSound = (kinds: Kinds): Kinds =>
    (kinds & UNTOLD) |
    (kinds & (VIDEO | PICTURE_GROUP) ? VIDEO : 0) |
    (kinds & (SOUND | BUS | GROUP) ? SOUND : 0);

/** The members of a video file that are sounds. */
const FILE_SOUNDS: ReadonlySet<string> = new Set(['_playhead', 'audio']);

/** The kinds of the member `name`, which is no picture, of a value of `kinds`. */
export const memberKinds = (kinds: Kinds, name: string): Kinds => {
    const parts = pictureOrSound(kinds);
    return parts & VIDEO
        ? (parts & ~VIDEO) | (FILE_SOUNDS.has(name) ? SOUND : UNTOLD)
        : parts;
};

/** The one kind that a value of `kinds` has, or null for any other. */
export const kindGivenBy = (kinds: Kinds): TrackValueKind | null =>
    ONLY.get(kinds) ?? null;
