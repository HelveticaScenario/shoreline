/** The kinds of what the DSL's own functions and types give. */
import {
    BUS,
    GROUP,
    PICTURE_GROUP,
    SOUND,
    UNTOLD,
    VIDEO,
    type Kinds,
} from './kindSets';
import { givesVideo, isVideoName } from './videoNames';

/** The globals that make a bus or a group. */
export const MAKERS: ReadonlyMap<string, Kinds> = new Map([
    ['$bus', BUS],
    ['$group', GROUP],
]);

/** What a value with each of the types of pictures can be. */
export const PICTURE_TYPES: ReadonlyMap<string, Kinds> = new Map([
    ['VideoFile', VIDEO],
    ['VideoGroup', PICTURE_GROUP],
    ['VideoSignal', VIDEO],
    ['VideoTrack', VIDEO | PICTURE_GROUP],
    ['VideoTrackTap', VIDEO],
]);

/** What a call of `$v.<name>` gives. */
export function madeBy(name: string): Kinds {
    if (name === 'group') {
        return PICTURE_GROUP;
    }
    if (!givesVideo(`v.${name}`)) {
        return name === 'toCV' ? SOUND : UNTOLD;
    }
    // A name that `$v` lacks can be the start of any of its names.
    return isVideoName(name) ? VIDEO : VIDEO | PICTURE_GROUP;
}
