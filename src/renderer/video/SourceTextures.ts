/// <reference types="@webgpu/types" />
import {
    type PlaylistPosition,
    samePaths,
    sameSource,
    type VideoSourceDef,
} from '../../shared/video/videoGraph';
import { mediaUrl } from '../../shared/video/mediaUrl';
import { PlaylistClips, unloadVideo } from './PlaylistClips';

const FORMAT: GPUTextureFormat = 'rgba8unorm';

/** Opens the stream of a camera or a screen. */
export type OpenStream = (def: VideoSourceDef) => Promise<MediaStream>;

interface Entry {
    def: VideoSourceDef;
    /** Whether the shader samples this source as a texture (false for playhead-only videos). */
    sampled: boolean;
    texture: GPUTexture | null;
    view: GPUTextureView;
    /** The element whose picture shows. */
    video: HTMLVideoElement | null;
    /** The files of a playlist, which take turns to be `video`. */
    clips: PlaylistClips | null;
    /** What a camera or screen is showing; stopped when the entry is dropped. */
    stream: MediaStream | null;
    /** True when the video has a frame the texture has not been given yet. */
    fresh: boolean;
    /** Whether `video` has shown a frame since it became the picture. */
    hasShown: boolean;
    disposed: boolean;
}

const isLive = (def: VideoSourceDef) =>
    def.kind === 'camera' || def.kind === 'screen';

/** Whether a source plays files from the workspace, and so has a position. */
const isRecording = (def: VideoSourceDef) =>
    def.kind === 'video' || def.kind === 'playlist';

/** The same files, whatever their playback settings; a camera or screen has none. */
const sameFile = (a: VideoSourceDef, b: VideoSourceDef) =>
    !isLive(a) && a.kind === b.kind && samePaths(a, b);

const stopStream = (stream: MediaStream) => {
    for (const track of stream.getTracks()) track.stop();
};

/**
 * The pictures, recordings, cameras and screens a shader samples, as GPU
 * textures. Each is a black texel until it has loaded; a video's texture is
 * refreshed whenever the video has a new frame.
 */
export class SourceTextures {
    /** Changes whenever a texture is created, replaced or destroyed. */
    generation = 0;
    /** The live entries, indexed as the shader's `sources`. */
    private order: Entry[] = [];
    private playing = true;
    private readonly placeholder: GPUTextureView;
    private readonly placeholderTexture: GPUTexture;

    constructor(
        private readonly device: GPUDevice,
        private readonly onError: (message: string) => void,
        private readonly openStream?: OpenStream,
    ) {
        this.placeholderTexture = device.createTexture({
            format: FORMAT,
            size: [1, 1],
            usage: GPUTextureUsage.TEXTURE_BINDING,
        });
        this.placeholder = this.placeholderTexture.createView();
    }

    /**
     * Makes the set match `defs`. Entries `0..sampledCount` upload GPU
     * textures; trailing entries are playhead-only videos whose elements still
     * play and keep their positions across updates. A file that is still
     * wanted keeps its element even when its speed, loop points or sampled
     * status change; the rest are dropped.
     */
    sync(defs: VideoSourceDef[], sampledCount = defs.length): void {
        const unclaimed = new Set(this.order);
        const claimed: (Entry | undefined)[] = defs.map(() => undefined);
        for (const matches of [sameSource, sameFile]) {
            defs.forEach((def, i) => {
                if (claimed[i] !== undefined) return;
                for (const entry of unclaimed) {
                    if (matches(entry.def, def)) {
                        unclaimed.delete(entry);
                        claimed[i] = entry;
                        return;
                    }
                }
            });
        }
        for (const entry of unclaimed) this.dispose(entry);
        this.order = defs.map((def, i) => {
            const sampled = i < sampledCount;
            const entry = claimed[i];
            if (entry === undefined) return this.create(def, sampled);
            if (entry.sampled && !sampled && entry.texture !== null) {
                entry.texture.destroy();
                entry.texture = null;
                entry.view = this.placeholder;
            }
            if (!entry.sampled && sampled) {
                // Force an upload on the next frame now that the shader reads it.
                entry.fresh = true;
            }
            entry.sampled = sampled;
            if (!sameSource(entry.def, def)) {
                entry.def = def;
                this.applyPlayback(entry);
            }
            return entry;
        });
        this.generation++;
    }

    /** Pauses every video where it is, and holds videos that arrive later. */
    pause(): void {
        this.playing = false;
        for (const entry of this.order) this.syncPlayback(entry);
    }

    /** Plays every video again from its loop start. */
    restart(): void {
        this.playing = true;
        for (const entry of this.order) {
            if (entry.clips !== null) {
                entry.clips.rewind();
                if (entry.video !== entry.clips.video) this.showClip(entry);
            } else if (entry.video !== null && !isLive(entry.def)) {
                entry.video.currentTime = entry.def.loopStart ?? 0;
            }
            this.syncPlayback(entry);
        }
    }

    view(index: number): GPUTextureView {
        return this.order[index]?.view ?? this.placeholder;
    }

    /**
     * Current playback position of source `index` in seconds, within the file
     * that shows for a playlist, or null if it plays no file.
     */
    currentTime(index: number): number | null {
        const entry = this.order[index];
        if (
            entry === undefined ||
            !isRecording(entry.def) ||
            entry.video === null
        ) {
            return null;
        }
        const { loopStart = 0, loopEnd } = entry.def;
        if (loopEnd !== undefined && entry.video.currentTime >= loopEnd) {
            entry.video.currentTime = loopStart;
        }
        const time = entry.video.currentTime;
        return Number.isFinite(time) ? time : null;
    }

    /**
     * Which file of playlist `index` shows and where in it the picture is, or
     * null until that file has shown a frame.
     */
    playlistPosition(
        index: number,
    ): (PlaylistPosition & { speed: number }) | null {
        const entry = this.order[index];
        if (!entry?.clips || !entry.hasShown) return null;
        const seconds = this.currentTime(index);
        if (seconds === null) return null;
        return {
            file: entry.clips.index,
            seconds,
            speed: entry.def.speed ?? 1,
        };
    }

    /** Copies the newest frame of each playing, sampled video into its texture. */
    update(): void {
        for (const entry of this.order) {
            const { video } = entry;
            if (
                !entry.sampled ||
                video === null ||
                !entry.fresh ||
                video.videoWidth === 0
            ) {
                continue;
            }
            entry.fresh = false;
            if (
                entry.texture === null ||
                entry.texture.width !== video.videoWidth ||
                entry.texture.height !== video.videoHeight
            ) {
                this.replaceTexture(entry, video.videoWidth, video.videoHeight);
            }
            try {
                this.device.queue.copyExternalImageToTexture(
                    { source: video },
                    { texture: entry.texture! },
                    [video.videoWidth, video.videoHeight],
                );
            } catch (error) {
                this.fail(entry, error);
            }
        }
    }

    destroy(): void {
        for (const entry of this.order) this.dispose(entry);
        this.order = [];
        this.placeholderTexture.destroy();
    }

    private create(def: VideoSourceDef, sampled: boolean): Entry {
        const entry: Entry = {
            clips: null,
            def,
            disposed: false,
            fresh: false,
            hasShown: false,
            sampled,
            stream: null,
            texture: null,
            video: null,
            view: this.placeholder,
        };
        if (def.kind === 'image') void this.loadImage(entry);
        else if (def.kind === 'video') this.loadVideo(entry);
        else if (def.kind === 'playlist') this.loadPlaylist(entry);
        else this.loadLive(entry);
        return entry;
    }

    private async loadImage(entry: Entry): Promise<void> {
        try {
            const response = await fetch(mediaUrl(entry.def.path));
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const bitmap = await createImageBitmap(await response.blob());
            if (entry.disposed) {
                bitmap.close();
                return;
            }
            this.replaceTexture(entry, bitmap.width, bitmap.height);
            this.device.queue.copyExternalImageToTexture(
                { source: bitmap },
                { texture: entry.texture! },
                [bitmap.width, bitmap.height],
            );
            bitmap.close();
        } catch (error) {
            this.fail(entry, error);
        }
    }

    /**
     * Shows `video` as the picture of `entry`: each new frame marks the entry
     * fresh and returns to the loop start at the loop end.
     */
    private show(entry: Entry, video: HTMLVideoElement): void {
        entry.video = video;
        entry.hasShown = false;
        const onFrame = () => {
            if (entry.disposed || entry.video !== video) return;
            entry.fresh = true;
            entry.hasShown = true;
            const { loopStart = 0, loopEnd } = entry.def;
            if (loopEnd !== undefined && video.currentTime >= loopEnd) {
                video.currentTime = loopStart;
            }
            video.requestVideoFrameCallback(onFrame);
        };
        video.requestVideoFrameCallback(onFrame);
    }

    /** A muted video element of `entry` that reports its errors, naming the file `path`. */
    private createVideo(
        entry: Entry,
        fallback: string,
        path: string,
    ): HTMLVideoElement {
        const video = document.createElement('video');
        video.muted = true;
        video.playsInline = true;
        video.addEventListener('error', () => {
            this.fail(entry, video.error?.message || fallback, path);
            if (!entry.disposed && entry.clips?.fail(video)) {
                this.showClip(entry);
            }
        });
        return video;
    }

    /** A video element of `entry` that loads the workspace file `path`. */
    private openFile(entry: Entry, path: string): HTMLVideoElement {
        const video = this.createVideo(
            entry,
            'the file could not be played',
            path,
        );
        video.crossOrigin = 'anonymous';
        video.preload = 'auto';
        // Without a loop end the file plays to its end, then a playlist goes on
        // to its next file and a video returns to the loop start.
        video.addEventListener('ended', () => {
            if (entry.disposed || entry.video !== video) return;
            if (entry.clips !== null) {
                if (entry.clips.advance()) this.showClip(entry);
                return;
            }
            video.currentTime = entry.def.loopStart ?? 0;
            this.syncPlayback(entry);
        });
        // A file whose audio decodes but whose picture does not loads without
        // an error and reports no frame size.
        video.addEventListener('loadedmetadata', () => {
            if (video.videoWidth === 0) {
                this.fail(
                    entry,
                    'the file has no picture the app can decode',
                    path,
                );
            }
            if (entry.video === video) this.applyPlayback(entry);
        });
        video.src = mediaUrl(path);
        return video;
    }

    private loadVideo(entry: Entry): void {
        this.show(entry, this.openFile(entry, entry.def.path));
        this.applyPlayback(entry);
    }

    private loadPlaylist(entry: Entry): void {
        entry.clips = new PlaylistClips(entry.def.paths ?? [], (path) =>
            this.openFile(entry, path),
        );
        this.showClip(entry);
    }

    /**
     * Shows and plays the file a playlist has come to. The texture keeps the
     * last frame of the file before it until the new one has a frame.
     */
    private showClip(entry: Entry): void {
        if (entry.clips === null) return;
        this.show(entry, entry.clips.video);
        this.applyPlayback(entry);
    }

    /** Shows a camera or a screen: a video element with a stream for a source. */
    private loadLive(entry: Entry): void {
        const video = this.createVideo(
            entry,
            'the picture could not be shown',
            '',
        );
        this.show(entry, video);
        if (this.openStream === undefined) {
            this.fail(entry, 'live sources are not available here');
            return;
        }
        this.openStream(entry.def).then(
            (stream) => {
                if (entry.disposed) {
                    stopStream(stream);
                    return;
                }
                entry.stream = stream;
                stream
                    .getVideoTracks()[0]
                    ?.addEventListener('ended', () =>
                        this.fail(
                            entry,
                            'the source stopped sending a picture',
                        ),
                    );
                video.srcObject = stream;
                this.syncPlayback(entry);
            },
            (error: unknown) => this.fail(entry, error),
        );
    }

    /** Gives a video its speed and loop points, moving it into the loop if it is outside. */
    private applyPlayback(entry: Entry): void {
        const { video } = entry;
        if (video === null) return;
        const { speed = 1, loopStart = 0, loopEnd } = entry.def;
        video.playbackRate = speed;
        video.loop =
            entry.clips === null && loopStart === 0 && loopEnd === undefined;
        const outside =
            video.currentTime < loopStart ||
            (loopEnd !== undefined && video.currentTime >= loopEnd);
        if (outside) video.currentTime = loopStart;
        this.syncPlayback(entry);
    }

    /** Starts or pauses a video: it plays while the engine runs and its speed is above 0. */
    private syncPlayback(entry: Entry): void {
        const { video } = entry;
        if (video === null) return;
        if (this.playing && (entry.def.speed ?? 1) > 0) {
            video.play().catch((error: unknown) => {
                // A pause that lands while play() is pending cancels it.
                if (error instanceof Error && error.name === 'AbortError') {
                    return;
                }
                // A playlist that has moved on has already passed over the file.
                if (entry.clips !== null && entry.video !== video) return;
                this.fail(entry, error);
            });
        } else {
            video.pause();
        }
    }

    private replaceTexture(entry: Entry, width: number, height: number): void {
        entry.texture?.destroy();
        entry.texture = this.device.createTexture({
            format: FORMAT,
            size: [width, height],
            usage:
                GPUTextureUsage.TEXTURE_BINDING |
                GPUTextureUsage.COPY_DST |
                GPUTextureUsage.RENDER_ATTACHMENT,
        });
        entry.view = entry.texture.createView();
        this.generation++;
    }

    /** Reports an error of `entry`, about the file `path` where it plays one. */
    private fail(
        entry: Entry,
        error: unknown,
        path = entry.clips?.path ?? entry.def.path,
    ): void {
        if (entry.disposed) return;
        const detail = error instanceof Error ? error.message : String(error);
        const hint = isRecording(entry.def)
            ? ' (the app plays H.264, HEVC, VP8/VP9 and AV1; ProRes, Motion JPEG and other codecs need converting)'
            : '';
        const label = isLive(entry.def)
            ? entry.def.kind
            : `${entry.def.kind === 'image' ? 'image' : 'video'} "${path}"`;
        this.onError(`${label}: ${detail}${hint}`);
    }

    private dispose(entry: Entry): void {
        entry.disposed = true;
        if (entry.stream !== null) stopStream(entry.stream);
        if (entry.clips !== null) entry.clips.unload();
        else if (entry.video !== null) unloadVideo(entry.video);
        entry.texture?.destroy();
    }
}
