import type { VideoOutput } from './VideoOutput';

/**
 * What `$v.group()` gives: the mix of the tracks that play into it, through its
 * function. It is not a picture itself: a label shows it, and nothing chains on
 * it but `.track()`.
 */
export class VideoGroup {
    constructor(
        /** Tells the mix of this group from those of the patch's others. */
        readonly index: number,
        /** The picture the group's track shows. */
        readonly played: VideoOutput,
    ) {}

    /** The group with how its track mixes. */
    track(options?: unknown): unknown {
        return this.played.ops.track(this, options);
    }
}
