import {
    callArguments,
    methodCall,
    slotPath,
    trackKindOf,
    type ScopeIndex,
    type ShorelineNode,
} from '@shoreline/lang';
import { VIDEO_LEVELS, type VideoLevel } from '../shared/video/videoMix';
import { isVideoCall } from './videoCalls';

/** `name` as the numeric option of a picture's `.track()` that it is. */
export function videoLevel(name: string | null): VideoLevel | undefined {
    return VIDEO_LEVELS.find((level) => level === name);
}

/** The level that a value written for a picture sets. */
interface PictureLevel {
    level: VideoLevel;
    /** The value is only a part of what is given, as in a list. */
    isPart: boolean;
    /** What `$v.setMainOpacity` is given, or null for an option of `.track()`. */
    mainOpacity: ShorelineNode | null;
}

/**
 * What `value` sets, if it is in the options of a picture's `.track()` or in what
 * `$v.setMainOpacity` is given.
 */
export function pictureLevelOf(
    value: ShorelineNode,
    scopes: ScopeIndex,
): PictureLevel | null {
    const slot = slotPath(value, scopes);
    if (!slot || slot.index !== 0) {
        return null;
    }
    const { call, path } = slot;
    if (isVideoCall(call, 'setMainOpacity', scopes)) {
        return {
            isPart: path.length > 0,
            level: 'opacity',
            mainOpacity: callArguments(call)[0],
        };
    }
    const [first, ...inside] = path;
    const level =
        first && 'member' in first ? videoLevel(first.member) : undefined;
    return level !== undefined &&
        methodCall(call)?.name === 'track' &&
        trackKindOf(call, scopes) === 'video'
        ? { isPart: inside.length > 0, level, mainOpacity: null }
        : null;
}
