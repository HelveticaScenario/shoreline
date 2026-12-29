/** Which names of the DSL give pictures. */
import { VIDEO_CHAIN, VIDEO_DOCS } from '../shared/dsl/videoDocs';

/** Whether the global function `name`, without its `$`, gives a picture. */
export const givesVideo = (name: string): boolean =>
    /^v\.(?!(?:toCV|buffer|set[A-Z]\w*)$)/.test(name);

const VIDEO_NAMES: ReadonlySet<string> = new Set(
    VIDEO_DOCS.map(({ name }) => name),
);

/** Whether `$v` has a member `name`. */
export const isVideoName = (name: string): boolean => VIDEO_NAMES.has(name);

/**
 * Methods of a picture that a sound, a list or a string has too. The run refuses
 * `out` and `write`. A track with one is still a picture, so that its other uses
 * are no more errors.
 */
const SHARED_METHODS: ReadonlySet<string> = new Set([
    'add',
    'fold',
    'mix',
    'out',
    'pipeMix',
    'range',
    'repeat',
    'rotate',
    'scale',
    'shift',
    'track',
    'wet',
    'wrap',
    'write',
]);

/**
 * Methods that only pictures have, and that give a picture; `read` is of a
 * `$v.buffer()`, which the run refuses.
 */
const PICTURE_METHODS: ReadonlySet<string> = new Set([
    ...VIDEO_CHAIN.map(({ name }) => name).filter(
        (name) => name !== 'toCV' && !SHARED_METHODS.has(name),
    ),
    'read',
]);

/** Those of the shared methods that the name of a sound's track lacks and a picture has. */
const UNLIKE_SOUND: ReadonlySet<string> = new Set([
    'mix',
    'repeat',
    'scale',
    'shift',
]);

/** Whether the name of a track that has a method `name` is a picture. */
export const isPictureName = (name: string): boolean => UNLIKE_SOUND.has(name);

/**
 * Whose method `name` is, of those that can give a picture: only a picture's,
 * or one that sound `shared`s. Null for any other.
 */
export function pictureMethod(name: string): 'picture' | 'shared' | null {
    if (SHARED_METHODS.has(name)) {
        return 'shared';
    }
    return PICTURE_METHODS.has(name) ? 'picture' : null;
}
