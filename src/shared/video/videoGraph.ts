import type { VideoMixState } from '@modular/core';
import type { PatchLocation } from '@shoreline/lang';
import type { VideoLevel } from './videoMix';

/**
 * How a video module input reads its value. Every signal is an RGBA color per
 * pixel: an `rgba` input takes it whole, and a `number` input takes its luma.
 * A number given to an `rgba` input is an opaque gray of that level.
 */
export type VideoInputKind = 'rgba' | 'number';

/**
 * Most frame delays one pass can store: its picture takes one of the eight
 * color attachments WebGPU guarantees.
 */
export const MAX_FRAME_DELAYS = 7;

/**
 * The key of what the frame delay `key` stores for the track `reader` alone, which
 * is in a loop with a track whose name the delay reads.
 */
export const delayKeyFor = (key: string, reader: string): string =>
    `${key}@${reader}`;

/** The frame delay that `key`, one of {@link delayKeyFor} or its own, is of. */
export const delayOfKey = (key: string): string => key.split('@')[0];

/** Where a module input reads its value from. */
export type VideoValue =
    | { kind: 'node'; id: string }
    | { kind: 'const'; value: number }
    /** Index into the per-frame uniform slots. */
    | { kind: 'uniform'; slot: number }
    /** Seconds since the audio engine last started running. */
    | { kind: 'time' };

/** A value the shader reads once per frame: a constant or a uniform slot. */
export type VideoSetting = Extract<
    VideoValue,
    { kind: 'const' } | { kind: 'uniform' }
>;

/**
 * What drives each level of a video track that a signal or a slider sets. Those
 * that the patch writes as numbers, or leaves out, are in the track's mix.
 */
export type VideoLevelSignals = Partial<Record<VideoLevel, VideoSetting>>;

/** What a node reads from a texture. */
export type VideoResource =
    /** A row of the audio history texture. */
    | { kind: 'history'; row: number }
    /** The media at `index` in the patch's `sources`. */
    | { kind: 'source'; index: number }
    /** The XY scope at `index` in the patch's `scopes`. */
    | { kind: 'scope'; index: number }
    /** What the frame delay `key` stored on the previous frame. */
    | { kind: 'delay'; key: string }
    /** The picture of the video track `key` on this frame, as the mixer shows it. */
    | { kind: 'track'; key: string }
    /** What `track` was on the previous frame. */
    | { kind: 'last'; key: string }
    /** The picture of the video track `key` on the previous frame, before its
     *  options and mute. */
    | { kind: 'own'; key: string }
    /** The finished picture `number` of the previous frame; 0 is the screen. */
    | { kind: 'picture'; number: number }
    /** The finished picture 0 of this frame, before the main pass and fader. */
    | { kind: 'mix' }
    /** The mix, on this frame, of the tracks that play into the group `index`. */
    | { kind: 'group'; index: number };

export interface VideoNode {
    id: string;
    kind: string;
    inputs: Record<string, VideoValue>;
    /** Enumerated module options; omitted entries take the module default. */
    params?: Record<string, string>;
    /** The texture a node of a module that reads one samples. */
    resource?: VideoResource;
}

/**
 * One full-frame draw. `nodes` is in dependency order: a node only references
 * nodes that precede it.
 */
export interface VideoPass {
    /** What the pass draws, as error messages name it. */
    label: string;
    nodes: VideoNode[];
    /** The picture; null for the pass that only stores delays. */
    output: VideoValue | null;
    /** The frame delays the pass stores, and what each holds for the next frame. */
    delays: { key: string; input: VideoValue }[];
}

/** A {@link VideoPass} as a shader of its own. */
export interface CompiledVideoPass {
    label: string;
    /** One WGSL module with the entry points `vs` and `fs`. */
    wgsl: string;
    /** The patch's uniform slot behind each slot of the shader. */
    slots: number[];
    /** What each texture binding reads, from `FIRST_TEXTURE_BINDING` up. */
    textures: VideoResource[];
    /** The keys of the delays the pass stores, in the order it writes them. */
    delays: string[];
}

/** Samples per row of the audio history texture; matches `VIDEO_HISTORY_LEN` in Rust. */
export const VIDEO_HISTORY_LEN = 4096;

/** Number of audio-signal taps the engine publishes; matches `MAX_VIDEO_TAPS` in Rust. */
export const MAX_VIDEO_TAPS = 64;

/** An input source that feeds one uniform slot, with that source's current value. */
export type VideoUniform = {
    slot: number;
    value: number;
} & (
    | {
          /** A slider or button. */
          kind: 'control';
          /** Module id of the control's backing module. */
          moduleId: string;
      }
    | {
          /** An audio signal, played back from its engine tap each frame. */
          kind: 'tap';
          /** Index of the tap slot the engine publishes the signal to. */
          tap: number;
      }
);

/** How the editor draws a preview. */
export type VideoPreviewView = 'image' | 'waveform' | 'vectorscope';

/** Editor-side description of one `$v.preview` call. */
export interface VideoPreviewSite {
    /** Position among the shader's previews; frames carry the same index. */
    index: number;
    view: VideoPreviewView;
    sourceLocation?: PatchLocation;
}

/** Where a playlist's picture is. */
export interface PlaylistPosition {
    /** Which of the playlist's files shows. */
    file: number;
    /** Seconds into that file. */
    seconds: number;
}

/** What the video renderer writes to a backing audio module. */
export type VideoCvValue =
    | {
          id: string;
          value: number;
          /** `'cv'` writes a 0..1 `$signal`; `'playhead'` writes an f64 `_videoPlayhead`. */
          kind: 'cv' | 'playhead';
      }
    | (PlaylistPosition & {
          id: string;
          /** Tells a `_mediaAudio` where the picture it follows is. */
          kind: 'sound';
          /** Playback rate of the picture. */
          speed: number;
          /** When the picture was there, as `Date.now()` gives it. */
          at: number;
      });

/** A video source whose playback position, in seconds, feeds an f64 audio signal. */
export interface VideoPlayhead {
    /** Module id of the `_videoPlayhead` the playback position is written to. */
    id: string;
    /** Index into the graph's `sources` of the video being tracked. */
    source: number;
}

/** The sound of a playlist whose picture plays, which follows that picture. */
export interface VideoSound {
    /** Module id of the `_mediaAudio` the picture's position is written to. */
    id: string;
    /** Index into the graph's `sources` of the playlist. */
    source: number;
}

/**
 * One drawn preview, as tightly packed RGBA8 rows from the top. The alpha is
 * the signal's own and the color is not laid over anything, so a transparent
 * pixel is distinct from black.
 */
export interface VideoPreviewFrame {
    /** Position among the shader's previews. */
    index: number;
    width: number;
    height: number;
    data: Uint8Array<ArrayBuffer>;
}

/** A tap's recent audio-rate samples that the shader reads along a scanline. */
export interface VideoHistory {
    /** The engine tap that carries the signal. */
    tap: number;
    /** Samples the shader spans; at most {@link VIDEO_HISTORY_LEN}. */
    samples: number;
    /** Start the window at a rising zero crossing, so a periodic wave holds still. */
    trigger: boolean;
}

/** New audio-rate samples of one engine tap, oldest first, in volts. */
export interface VideoTapSamples {
    tap: number;
    samples: Float32Array;
    /**
     * One past the engine position of the newest sample, wrapping at 32 bits.
     * A position is the same moment in every tap, so taps line up by it.
     */
    head: number;
    sampleRate: number;
}

/**
 * A patch's video shader and the audio engine update it belongs to. The
 * numbering of the audio taps changes with every patch, so the renderer
 * switches shader only once the engine reports that update applied.
 */
export interface VideoShaderUpdate {
    shader: CompiledVideoShader | null;
    updateId: number;
    /** How the shader's tracks mix and which show; null for a patch without any. */
    mix: VideoMixState | null;
}

/**
 * The taps a pull reads afresh from the engine's newest samples, rather than
 * from where the previous pull left off: every tap, or the listed slots.
 */
export type VideoRestart = 'all' | number[];

/** What the video renderer asks the main process for once per frame. */
export interface VideoPull {
    /** False while the engine is stopped; the picture holds still until it runs again. */
    running: boolean;
    /** Id of the latest patch update the audio engine has applied. */
    applied: number;
    /** Id of the latest queued patch update the audio engine discarded. */
    cancelled: number;
    /** The audio taps' samples since the last pull; empty while stopped. */
    taps: VideoTapSamples[];
}

/**
 * A new value for a control the video graph reads. Each shader binds the
 * control to its own uniform slot, so the renderer looks the slot up in every
 * program it holds.
 */
export interface VideoUniformUpdate {
    /** Module id of the control's backing module. */
    moduleId: string;
    value: number;
}

/**
 * A video patch, its passes as `P`. The lists of uniforms, audio signals,
 * media and scopes belong to the whole patch, and every pass indexes into them.
 */
interface VideoPlan<P> {
    /**
     * The video tracks, the lowest first; none when the patch only previews or
     * tracks playheads. Those of one group are laid over one another in its mix,
     * and those without a group in the picture of their number. `key` names the
     * track in the mixer.
     */
    tracks: {
        key: string;
        /** The number of the finished picture it shows in, through the groups
         *  around it; 0 is the screen. */
        picture: number;
        /** The group whose mix it is laid into; absent for a track laid into its
         *  picture. */
        group?: number;
        pass: P;
        signals: VideoLevelSignals;
    }[];
    /**
     * The index of every track, in the order a frame draws them: each after the
     * tracks whose picture of this frame it reads.
     */
    drawOrder: number[];
    /**
     * What happens to picture 0 on its way to the screen. `pass` draws what the
     * patch makes of it, null for the picture as it is. `signal` drives the
     * opacity of the result where a signal or a slider sets it; the track mix
     * has the number otherwise.
     */
    main: { pass: P | null; signal?: VideoSetting };
    /** Stores the frame delays that only previews and `$v.toCV` read. */
    delays: P | null;
    /**
     * Signals drawn into small targets, in call order. The editor shows each
     * beside the code or, where `cv` is set, the renderer averages a region of
     * it into an audio control signal.
     */
    previews: { pass: P; cv?: VideoCvSample }[];
    /** Slot `i` is `uniforms[i]`. */
    uniforms: VideoUniform[];
    /** Row `i` of the audio history texture is `histories[i]`. */
    histories: VideoHistory[];
    /**
     * Media the passes sample (`0..sampledSourceCount`) followed by any
     * playhead-only videos, whose frames no shader reads.
     */
    sources: VideoSourceDef[];
    /** Number of leading `sources` entries that passes sample. */
    sampledSourceCount: number;
    /** Videos whose playback positions feed `_videoPlayhead` modules. */
    playheads: VideoPlayhead[];
    /** The playlists' sounds that follow their pictures. */
    sounds: VideoSound[];
    /** The XY scopes the passes sample, drawn before them. */
    scopes: VideoScope[];
}

export type VideoGraph = VideoPlan<VideoPass>;

export type CompiledVideoShader = VideoPlan<CompiledVideoPass> & {
    /**
     * A stamp per tap slot, set by the main process: a slot whose stamp is the
     * same in two shaders carries the same signal, unbroken, through the patch
     * update between them; 0 marks a slot the shader does not use.
     */
    tapStamps?: number[];
};

/** How a picture or scope of another shape fills the frame. */
export type VideoFit = 'cover' | 'contain' | 'stretch';

export const VIDEO_FITS: readonly VideoFit[] = ['cover', 'contain', 'stretch'];

/**
 * An XY scope: pairs of audio signals drawn as a glowing beam, x across and y
 * up, into a texture the size of the frame that `scopeXY` nodes sample. The
 * beam fades by `persistence` each frame, so it leaves a trail.
 */
export interface VideoScope {
    /** Names the scope from one patch update to the next, so it keeps its trail. */
    key: string;
    /** Each trace's horizontal and vertical signal, as rows of `histories`. */
    traces: { x: number; y: number }[];
    /** Samples of each signal drawn per frame, newest last; at most {@link VIDEO_HISTORY_LEN}. */
    samples: number;
    /** Volts at the left and right edges of the source box. */
    xRange: [number, number];
    /** Volts at the bottom and top edges of the source box. */
    yRange: [number, number];
    /** How the source voltage box fills the frame, matching `$v.video`'s fit rules. */
    fit: VideoFit;
    /** Brightness of the beam, 0 to 1. */
    intensity: VideoSetting;
    /** How much of the trail survives each frame, 0 (none) to 1 (all). */
    persistence: VideoSetting;
    /** Thickness of the beam relative to the standard width, which is 1. */
    lineWidth: VideoSetting;
    /** Draw a smooth curve between samples instead of straight segments. */
    upsample: boolean;
}

/** The range each scope setting is held in, and its default. */
export const SCOPE_SETTING_RANGES = {
    intensity: { default: 0.6, max: 1, min: 0 },
    lineWidth: { default: 1, max: 5, min: 0.1 },
    persistence: { default: 0.6, max: 1, min: 0 },
} as const;

/** Most traces one XY scope draws. */
export const MAX_SCOPE_TRACES = 32;

/** A picture, recording, playlist of recordings, camera or screen that a patch draws from. */
export interface VideoSourceDef {
    kind: 'image' | 'video' | 'playlist' | 'camera' | 'screen';
    /** Path relative to the workspace folder; empty for a playlist, a camera or a screen. */
    path: string;
    /** For a playlist, the paths of its videos in the order they play; at least one. */
    paths?: string[];
    /** For a camera, part of its name, matched without regard to case; the first camera when absent. */
    device?: string;
    /** For a screen, which display, counting from 1; the first when absent. */
    display?: number;
    /** Playback rate of a video or a playlist, 1 being normal speed and 0 paused. */
    speed?: number;
    /** Seconds into a video where playback loops back to; 0 when absent. */
    loopStart?: number;
    /** Seconds into a video where playback loops back to `loopStart`; the end of the file when absent. */
    loopEnd?: number;
}

/** Whether two definitions name the same files, in the same order. */
export const samePaths = (a: VideoSourceDef, b: VideoSourceDef): boolean =>
    a.path === b.path &&
    a.paths?.length === b.paths?.length &&
    (a.paths ?? []).every((path, i) => path === b.paths?.[i]);

/** Whether two definitions name the same media with the same settings. */
export const sameSource = (a: VideoSourceDef, b: VideoSourceDef): boolean =>
    a.kind === b.kind &&
    samePaths(a, b) &&
    a.device === b.device &&
    a.display === b.display &&
    a.speed === b.speed &&
    a.loopStart === b.loopStart &&
    a.loopEnd === b.loopEnd;

/** A region of the frame whose average becomes an audio control signal. */
export interface VideoCvSample {
    /** Module id of the `$signal` the average is written to. */
    id: string;
    /** Center of the region, as fractions of the frame (0, 0 is bottom left). */
    x: number;
    y: number;
    /** Half-width and half-height of the region, as fractions of the frame. */
    size: number;
}
