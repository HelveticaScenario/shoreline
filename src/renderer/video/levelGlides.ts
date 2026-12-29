import type { VideoLevels, VideoMixState } from '@modular/core';
import {
    VIDEO_LEVELS,
    VIDEO_MAIN_KEY,
    type VideoLevel,
} from '../../shared/video/videoMix';

/** Seconds a level takes to reach a new value, as a sound track's fader does. */
const GLIDE_SECONDS = 0.03;

/**
 * The most of a glide one frame plays. After a longer wait, as for a shader that
 * is still building, a level still sets off from the picture that stayed up.
 */
const MAX_STEP_SECONDS = 0.02;

interface Glide {
    value: number;
    target: number;
    /** Seconds until `value` is `target`. */
    left: number;
    /** Seconds its next move takes, where that is not `GLIDE_SECONDS`. */
    ramp?: number;
}

/** The levels `mix` sets, by the key of what they belong to. */
const levelsOf = ({ mainOpacity, strips }: VideoMixState) =>
    new Map<string, VideoLevels>([
        ...strips.map(({ key, levels }) => [key, levels] as const),
        [VIDEO_MAIN_KEY, { opacity: mainOpacity }],
    ]);

/** The way from one value to another; a hue goes the shorter way round. */
function distance(level: VideoLevel, from: number, to: number): number {
    const straight = to - from;
    return level === 'hue' ? straight - Math.round(straight) : straight;
}

/**
 * The value each level of each video track plays at, kept by the track's key
 * from one patch update to the next. A level moves in a straight line to a new
 * value, so that an edit does not make the picture jump.
 */
export class LevelGlides {
    private readonly tracks = new Map<string, Map<VideoLevel, Glide>>();
    private now = 0;
    /** Seconds of a glide that this frame plays. */
    private step = 0;

    /** Starts the frame at `now`, in seconds of a clock that never goes back. */
    begin(now: number): void {
        this.step = Math.min(now - this.now, MAX_STEP_SECONDS);
        this.now = now;
    }

    /**
     * The value on this frame of a level set to `target`. It sets off from the
     * previous frame, and a track that has not played yet starts at `target`.
     * On its way a hue may pass half a turn. Call this once a frame for each level.
     */
    glide(key: string, level: VideoLevel, target: number): number {
        const glide = this.tracks.get(key)?.get(level);
        if (glide === undefined) return this.jump(key, level, target);
        if (target !== glide.target) {
            glide.target = target;
            glide.left = glide.ramp ?? GLIDE_SECONDS;
            glide.ramp = undefined;
        }
        if (this.step >= glide.left) {
            glide.value = target;
            glide.left = 0;
        } else {
            glide.value +=
                distance(level, glide.value, target) * (this.step / glide.left);
            glide.left -= this.step;
        }
        return glide.value;
    }

    /**
     * Lets each level that `after` sets to another value than `before` take
     * `seconds` to get there, or the usual time when left out.
     */
    ramp(
        before: VideoMixState,
        after: VideoMixState,
        seconds: number | undefined,
    ): void {
        const was = levelsOf(before);
        for (const [key, levels] of levelsOf(after)) {
            for (const level of VIDEO_LEVELS) {
                const glide = this.tracks.get(key)?.get(level);
                if (glide && levels[level] !== was.get(key)?.[level]) {
                    glide.ramp = seconds;
                }
            }
        }
    }

    /** What every level last played at, by the key of its track. */
    values(): [key: string, levels: [level: VideoLevel, value: number][]][] {
        return Array.from(this.tracks, ([key, levels]) => [
            key,
            Array.from(levels, ([level, { value }]) => [level, value]),
        ]);
    }

    /** Puts a level at `value` at once, for a signal that moves it already. */
    jump(key: string, level: VideoLevel, value: number): number {
        let levels = this.tracks.get(key);
        if (levels === undefined) {
            levels = new Map();
            this.tracks.set(key, levels);
        }
        levels.set(level, { left: 0, target: value, value });
        return value;
    }

    /** Forgets every track but `keys`, so one that comes back starts afresh. */
    keep(keys: readonly string[]): void {
        const kept = new Set(keys);
        for (const key of this.tracks.keys()) {
            if (!kept.has(key)) this.tracks.delete(key);
        }
    }
}
