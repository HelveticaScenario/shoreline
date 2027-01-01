/** A video element, and which of the playlist's files it plays. */
interface Clip {
    index: number;
    video: HTMLVideoElement;
}

/** Stops a video element and lets go of what it loaded. */
export function unloadVideo(video: HTMLVideoElement): void {
    video.pause();
    video.srcObject = null;
    video.removeAttribute('src');
    video.load();
}

/**
 * The files of a playlist: the element that shows, and one for the file after
 * it, loading ahead of time so that the change leaves no gap. Files that fail
 * are passed over until the playlist starts again.
 */
export class PlaylistClips {
    private current: Clip;
    private next: Clip | null;
    private readonly broken = new Set<string>();

    /** `open` gives a paused element that loads the file at a path. */
    constructor(
        private readonly paths: readonly string[],
        private readonly open: (path: string) => HTMLVideoElement,
    ) {
        this.current = this.load(0);
        this.next = this.loadAfter(0);
    }

    /** The element that shows. */
    get video(): HTMLVideoElement {
        return this.current.video;
    }

    /** The path of the file that shows. */
    get path(): string {
        return this.paths[this.current.index];
    }

    /** The place in the playlist of the file that shows. */
    get index(): number {
        return this.current.index;
    }

    /** Shows the next file, the first after the last. False when none can play. */
    advance(): boolean {
        if (this.next === null) return false;
        unloadVideo(this.current.video);
        this.current = this.next;
        this.next = this.loadAfter(this.current.index);
        return true;
    }

    /** Goes back to the start of the first file, giving failed files another try. */
    rewind(): void {
        if (this.broken.size === 0 && this.current.index === 0) {
            this.current.video.currentTime = 0;
        } else if (this.broken.size === 0 && this.next?.index === 0) {
            this.advance();
        } else {
            this.unload();
            this.broken.clear();
            this.current = this.load(0);
            this.next = this.loadAfter(0);
        }
    }

    /** Passes over the file of `video`, which failed. True when another shows instead. */
    fail(video: HTMLVideoElement): boolean {
        const failed = [this.current, this.next].find(
            (clip) => clip?.video === video,
        );
        if (!failed) return false;
        this.broken.add(this.paths[failed.index]);
        if (this.next && this.broken.has(this.paths[this.next.index])) {
            unloadVideo(this.next.video);
            this.next = this.loadAfter(this.next.index);
        }
        return failed === this.current && this.advance();
    }

    unload(): void {
        unloadVideo(this.current.video);
        if (this.next) unloadVideo(this.next.video);
    }

    private load(index: number): Clip {
        return { index, video: this.open(this.paths[index]) };
    }

    /** The next file after `index` that has not failed, which can be the same one. */
    private loadAfter(index: number): Clip | null {
        const { length } = this.paths;
        for (let step = 1; step <= length; step++) {
            const at = (index + step) % length;
            if (!this.broken.has(this.paths[at])) return this.load(at);
        }
        return null;
    }
}
