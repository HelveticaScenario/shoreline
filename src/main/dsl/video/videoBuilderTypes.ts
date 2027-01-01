import type { PatchLocation } from '@shoreline/lang';
import {
    VIDEO_FITS,
    type VideoFit,
    type VideoNode,
    type VideoPreviewView,
    type VideoSourceDef,
    type VideoValue,
} from '../../../shared/video/videoGraph';
import type { FrameEdge } from '../../../shared/video/videoMix';
import {
    type AnyCollection,
    BaseCollection,
    type Collection,
    type CollectionWithRange,
    type ModuleOutput,
} from '../GraphBuilder';
import type { Channels } from '../../../shared/dsl/channels';
import { VideoGroup } from './VideoGroup';
import { VideoOutput } from './VideoOutput';
import { VideoTrack } from './VideoTrack';

/** An audio signal a video input reads: its lanes, which the engine sums to one. */
export type AudioSignal = AnyCollection;

/**
 * A constant, a video signal, or an audio signal (a slider, button or any
 * module output), whose live value drives an input.
 */
export type VideoSource = number | VideoOutput | AudioSignal;

/** What a frame delay holds for the next frame, and where the patch stores it. */
export interface StoredDelay {
    input: VideoValue;
    sourceLocation: PatchLocation | undefined;
}

/** What the builder needs from the patch it is building inside. */
export interface VideoGraphHost {
    /**
     * Current value of a slider or button's backing module, or undefined if
     * `moduleId` is not a control.
     */
    controlValue(moduleId: string): number | undefined;
    /** A number or note/Hz string as a constant audio signal, as `$c` lifts it. */
    constantSignal(value: number | string): AudioSignal;
    /**
     * Publishes `signal` to tap slot `slot`, as the engine's `_videoTap`
     * module, which sums its lanes to one.
     */
    publishTap(signal: AudioSignal, slot: number): void;
    /**
     * One side of each lane of `signal`, as `$left` or `$right` reads it: a
     * mono lane gives itself on both sides.
     */
    side(signal: AudioSignal, side: 'left' | 'right'): Collection;
    /** Whether `lane` is mono or stereo, as far as the DSL can tell. */
    channelsOf(lane: ModuleOutput): Channels;
    /** Natural voltage half-extents `[halfX, halfY]` of upstream `$svg` drawing(s), if any. */
    drawingBoundsOf(lane: ModuleOutput): [number, number] | undefined;
    /**
     * A `$signal` module with id `id` carrying 0..1, which the renderer
     * overwrites with a region average of a video signal.
     */
    cvSignal(id: string): CollectionWithRange;
    /**
     * An f64 `_videoPlayhead` module with id `id` initialized to `initialValue`,
     * which the renderer overwrites with a video's playback position in seconds.
     */
    playheadSignal(id: string, initialValue: number): Collection;
    /**
     * The decoded audio tracks of workspace media files, played one after
     * another in a loop at `playback.speed`, each between the loop points in
     * seconds, as an audio signal. Errors name `fn`, the `$v` function.
     */
    mediaAudio(
        fn: string,
        paths: readonly string[],
        playback: VideoAudioPlayback,
    ): Collection;
    /** Makes a sound from `mediaAudio` follow its picture, and gives its module's id. */
    followPicture(sound: Collection): string;
    /** Where the patch script is calling from, as V8 reports it. */
    sourceLocation(): PatchLocation | undefined;
    /** The top-level binding running now, or null between bindings. */
    bindingName(): string | null;
    /** Runs `fn` as a part of the top-level binding `binding`. */
    withBinding<T>(binding: string, fn: () => T): T;
    /** Captures the active top-level binding so lazy getters run under it. */
    captureBinding?(): <T>(fn: () => T) => T;
    /**
     * Whether a file exists in the workspace folder, for a friendly error when
     * a patch names missing media. Leave it out to skip the check.
     */
    mediaExists?(path: string): boolean;
}

/** How a video's audio plays: the video's speed and loop points. */
export interface VideoAudioPlayback {
    speed: number;
    loopStart: number;
    /** Seconds; the end of the track when absent. */
    loopEnd?: number;
}

export interface VideoAudioConfig {
    /** Audio samples the window spans, 2 to 4096 (default 512), at the engine's sample rate. */
    samples?: number;
    /** Start the window at a rising zero crossing so a periodic wave holds still (default true). */
    trigger?: boolean;
}

export interface VideoScopeConfig {
    /** How the voltage box fills the frame (default 'cover' for $svg, 'stretch' otherwise). */
    fit?: VideoFit;
    /** Volts at the left and right edges (default [-5, 5], or the drawing's fitted X span for $svg). */
    xRange?: [number, number];
    /** Volts at the bottom and top edges (default [-5, 5], or the drawing's fitted Y span for $svg). */
    yRange?: [number, number];
    /** Samples of each signal drawn per frame, 2 to 4096 (default 2048). */
    samples?: number;
    /** Brightness of the beam, 0 to 1 (default 0.6). */
    intensity?: number | AudioSignal;
    /** How much of the trail survives each frame, 0 to 1 (default 0.6). */
    persistence?: number | AudioSignal;
    /** Thickness of the beam: 1 is the standard width, 2 twice as thick, 0.1 to 5 (default 1). */
    lineWidth?: number | AudioSignal;
    /** Draw a smooth curve between samples instead of straight segments (default false). */
    upsample?: boolean;
}

export interface VideoCvConfig {
    /** Center of the region as a fraction of the frame width (default 0.5). */
    x?: number;
    /** Center of the region as a fraction of the frame height; 0 is the bottom (default 0.5). */
    y?: number;
    /** Half-extent of the region as a fraction of the frame (default 0.5, the whole frame). */
    size?: number;
}

export interface VideoPreviewConfig {
    /** How the editor draws the signal (default 'image'). */
    view?: VideoPreviewView;
}

export interface VideoOscConfig {
    shape?: 'sine' | 'triangle' | 'saw' | 'square';
    /** What the wave runs along (default the horizontal ramp, 0 to 1 across the frame). */
    input?: VideoSource;
}

/** Where a generator is drawn: the coordinates it reads at each pixel. */
export interface VideoPositionConfig {
    /** Horizontal coordinate at each pixel (default the horizontal ramp, 0 to 1 across the frame). */
    mapX?: VideoSource;
    /** Vertical coordinate at each pixel (default the vertical ramp, 0 to 1 up the frame). */
    mapY?: VideoSource;
}

export interface VideoRampConfig {
    /** Magnification about the center (default 1). */
    zoom?: VideoSource;
    /** Turns; positive turns the pattern clockwise (default 0). */
    rotate?: VideoSource;
    /** Horizontal move, as a fraction of frame width (default 0). */
    shiftX?: VideoSource;
    /** Vertical move, as a fraction of frame height (default 0). */
    shiftY?: VideoSource;
}

export interface VideoPictureConfig {
    /** What lies beyond the frame border (default 'clamp'). */
    edge?: FrameEdge;
}

export interface VideoNoiseConfig extends VideoPositionConfig {
    /** The noise algorithm (default 'simplex'). */
    type?: 'simplex' | 'perlin' | 'value' | 'fbm' | 'ridged';
}

export interface VideoKeepConfig {
    /** Keep the side below the threshold instead of the side above (default false). */
    invert?: boolean;
}

export interface VideoMaskConfig {
    /** Scale only the alpha, leaving the color for what reads this as a number (default false). */
    keepColor?: boolean;
}

export interface VideoLumaConfig extends VideoKeepConfig, VideoMaskConfig {}

export interface VideoEdgeConfig extends VideoPositionConfig {
    /** The curve the soft edge follows from inside to outside (default 'linear'). */
    falloff?: 'linear' | 'smooth' | 'smoother' | 'in' | 'out';
}

export interface VideoShapeConfig extends VideoEdgeConfig {
    shape?: 'circle' | 'box' | 'diamond';
}

export type VideoInputs = Record<string, VideoValue>;

/** A node's options and the texture it reads. */
export type VideoNodeExtra = Pick<VideoNode, 'params' | 'resource'>;

export function describe(value: unknown): string {
    if (value instanceof VideoOutput) return 'a video signal';
    if (value instanceof VideoTrack) {
        return "what .track() gives, which is only for a track's whole value";
    }
    if (value instanceof VideoGroup) {
        return "what $v.group() gives, which is only for a track's whole value";
    }
    if (value instanceof BaseCollection) {
        return 'an audio signal';
    }
    return String(value);
}

/** Validates a `fit` option, or returns `fallback` when omitted. */
export function fitOf(
    fn: string,
    value: unknown,
    fallback: VideoFit = 'cover',
): VideoFit {
    const fit = value ?? fallback;
    if (typeof fit !== 'string' || !VIDEO_FITS.includes(fit as VideoFit)) {
        throw new Error(
            `${fn}: fit must be one of ${VIDEO_FITS.join(', ')}, got ${describe(fit)}`,
        );
    }
    return fit as VideoFit;
}

/**
 * What the groups of `$v` functions in the `video*.ts` files need from the
 * builder: the primitives that turn arguments into node inputs and add nodes.
 */
export interface VideoCore {
    /** An input: a number, a video signal, or an audio signal. */
    value(fn: string, name: string, v: unknown): VideoValue;
    /** Each of `values` as an input, named by its key. */
    values(fn: string, values: Record<string, unknown>): VideoInputs;
    addNode(
        kind: string,
        inputs: VideoInputs,
        extra?: VideoNodeExtra,
    ): VideoOutput;
    /** The index of `def` among the media the graph samples, adding it on first use. */
    sourceIndex(def: VideoSourceDef): number;
    /**
     * Names this call among the calls of `kind` in the top-level binding it
     * runs in. The name is the same in the next patch update, wherever that
     * binding has moved, which is how stored frames and trails carry over.
     * Calls in statements without a name count together, in order.
     */
    callKey(kind: 'delay' | 'scope'): string;
    /** Makes frame delay `key` store `input` for the next frame. */
    storeDelay(key: string, input: VideoValue): void;
    /** Notes where the patch reads the finished picture `picture`. */
    notePictureRead(picture: number): void;
    /** Whether a workspace file exists. */
    mediaExists(path: string): boolean;
    /** The audio of workspace videos, one after another, as an audio signal. */
    mediaAudio(
        fn: string,
        paths: readonly string[],
        playback: VideoAudioPlayback,
    ): Collection;
    /** Notes that `sound` is the sound of the playlist `source`, to follow it if it plays. */
    notePlaylistSound(source: number, sound: Collection): void;
    /** Captures the active top-level binding for lazy video properties. */
    captureBinding(): <T>(fn: () => T) => T;
    /** The playback position of video source `source` in seconds, as an audio signal. */
    videoPlayhead(source: number, initialValue: number): Collection;
    /** One channel of a signal as a gray signal. */
    channel(
        input: VideoOutput,
        which?: 'r' | 'g' | 'b' | 'a' | 'luma',
    ): VideoOutput;
    /** A ramp across the frame: `horizontal` 0 to 1 across, `vertical` 0 to 1 up. */
    ramp(axis: 'horizontal' | 'vertical'): VideoOutput;
}

export interface VideoMediaConfig {
    /** How a picture of another shape fills the frame (default 'cover'). */
    fit?: VideoFit;
}

export interface VideoCameraConfig extends VideoMediaConfig {
    /** Part of the camera's name, matched without regard to case; the first camera by default. */
    device?: string;
}

export interface VideoScreenConfig extends VideoMediaConfig {
    /** Which display to show, counting from 1 (default 1). */
    display?: number;
}

export interface VideoVideoConfig extends VideoMediaConfig {
    /** Playback rate: 1 is normal speed, 0 holds the current frame (default 1). */
    speed?: number;
    /** Seconds the loop plays between, `[start, end]`; `end` defaults to the end of the file. */
    loop?: [start: number, end?: number];
}

export interface VideoPlaylistConfig extends VideoMediaConfig {
    /** Playback rate of every video: 1 is normal speed, 0 holds the current frame (default 1). */
    speed?: number;
}
