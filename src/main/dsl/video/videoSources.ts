import type { Collection } from '../GraphBuilder';
import type { VideoSourceDef } from '../../../shared/video/videoGraph';
import {
    describe,
    fitOf,
    type VideoCameraConfig,
    type VideoCore,
    type VideoPlaylistConfig,
    type VideoScreenConfig,
    type VideoVideoConfig,
} from './videoBuilderTypes';
import type { VideoOutput } from './VideoOutput';
import { assetPath } from '../assetPath';

/** The fastest playback rate the browser engine's media element supports. */
const MAX_SPEED = 16;

/**
 * The workspace-relative path of the file a `/`-rooted asset path names, or
 * an error naming `fn` when it is not a file of `kind` in the workspace folder.
 */
function mediaPath(
    core: VideoCore,
    fn: string,
    path: unknown,
    kind: 'image' | 'video',
): string {
    const rooted = assetPath(fn, path, kind);
    const relative = rooted.slice(1);
    if (!core.mediaExists(relative)) {
        throw new Error(`${fn}: no file "${rooted}" in the workspace folder`);
    }
    return relative;
}

/** The `speed` and `loop` options of `fn` as the fields of a source definition. */
function playback(
    fn: string,
    config: Pick<VideoVideoConfig, 'speed' | 'loop'> | undefined,
): Pick<VideoSourceDef, 'speed' | 'loopStart' | 'loopEnd'> {
    const out: Pick<VideoSourceDef, 'speed' | 'loopStart' | 'loopEnd'> = {};
    const speed = config?.speed ?? 1;
    if (typeof speed !== 'number' || !(speed >= 0 && speed <= MAX_SPEED)) {
        throw new Error(
            `${fn}: speed must be a number from 0 to ${MAX_SPEED} (video cannot play backwards), got ${describe(speed)}`,
        );
    }
    if (speed !== 1) out.speed = speed;
    const loop = config?.loop;
    if (loop !== undefined) {
        const [start, end] = Array.isArray(loop) ? loop : [];
        const valid =
            Array.isArray(loop) &&
            loop.length >= 1 &&
            loop.length <= 2 &&
            typeof start === 'number' &&
            Number.isFinite(start) &&
            start >= 0 &&
            (end === undefined ||
                (typeof end === 'number' &&
                    Number.isFinite(end) &&
                    end > start));
        if (!valid) {
            throw new Error(
                `${fn}: loop must be [start] or [start, end] in seconds with 0 <= start < end, got ${describe(loop)}`,
            );
        }
        if (start > 0) out.loopStart = start;
        if (end !== undefined) out.loopEnd = end;
    }
    return out;
}

/**
 * Gives the color of a video or a playlist its `.audio` and `._playhead`
 * properties: the sound of the files at `paths` and the playback position in
 * seconds, both as audio signals. Each is made on first read and reused
 * thereafter.
 */
function withVideoFile(
    core: VideoCore,
    fn: string,
    output: VideoOutput,
    paths: readonly string[],
    timing: Pick<VideoSourceDef, 'speed' | 'loopStart' | 'loopEnd'>,
    sourceIndex: number,
    kind: 'video' | 'playlist',
): VideoOutput {
    const runInBinding = core.captureBinding();
    let audio: Collection | undefined;
    let playhead: Collection | undefined;
    Object.defineProperties(output, {
        audio: {
            enumerable: true,
            get: () =>
                (audio ??= runInBinding(() => {
                    const sound = core.mediaAudio(fn, paths, {
                        speed: timing.speed ?? 1,
                        loopStart: timing.loopStart ?? 0,
                        ...(timing.loopEnd !== undefined && {
                            loopEnd: timing.loopEnd,
                        }),
                    });
                    if (kind === 'playlist') {
                        core.notePlaylistSound(sourceIndex, sound);
                    }
                    return sound;
                })),
        },
        _playhead: {
            enumerable: true,
            get: () =>
                (playhead ??= core.videoPlayhead(
                    sourceIndex,
                    timing.loopStart ?? 0,
                )),
        },
    });
    return output;
}

/** The `$v` functions that read pictures, recordings, cameras and screens. */
export function sourceMethods(core: VideoCore) {
    const source = (def: VideoSourceDef, fit: string): VideoOutput =>
        core.addNode(
            'source',
            {},
            {
                params: { fit },
                resource: { kind: 'source', index: core.sourceIndex(def) },
            },
        );
    const make =
        (fn: string, kind: 'image' | 'video') =>
        (path: string, config?: VideoVideoConfig): VideoOutput => {
            const fit = fitOf(fn, config?.fit);
            if (
                kind === 'image' &&
                (config?.speed !== undefined || config?.loop !== undefined)
            ) {
                throw new Error(`${fn}: speed and loop apply only to video`);
            }
            const normalized = mediaPath(core, fn, path, kind);
            const timing = kind === 'video' ? playback(fn, config) : {};
            const sourceIndex = core.sourceIndex({
                kind,
                path: normalized,
                ...timing,
            });
            const output = core.addNode(
                'source',
                {},
                {
                    params: { fit },
                    resource: { kind: 'source', index: sourceIndex },
                },
            );
            return kind === 'video'
                ? withVideoFile(
                      core,
                      fn,
                      output,
                      [normalized],
                      timing,
                      sourceIndex,
                      kind,
                  )
                : output;
        };
    return {
        /**
         * A picture from the workspace folder, drawn to fill the frame as `fit`
         * says.
         */
        image: make('$v.image', 'image'),

        /**
         * A recording from the workspace folder, played in a loop, muted, at
         * `speed` and between the `loop` points.
         */
        video: make('$v.video', 'video'),

        /**
         * Recordings from the workspace folder, played one after another,
         * muted, at `speed`, starting over after the last.
         */
        videoPlaylist: (
            paths: readonly string[],
            config?: VideoPlaylistConfig & Pick<VideoVideoConfig, 'loop'>,
        ): VideoOutput => {
            const fn = '$v.videoPlaylist';
            if (!Array.isArray(paths) || paths.length === 0) {
                throw new Error(
                    `${fn}: paths must be a list of one or more files, like ['/clips/a.mp4', '/clips/b.mp4'], got ${Array.isArray(paths) ? 'an empty list' : describe(paths)}`,
                );
            }
            const fit = fitOf(fn, config?.fit);
            if (config?.loop !== undefined) {
                throw new Error(
                    `${fn}: loop applies only to $v.video; a playlist plays each file whole`,
                );
            }
            // Array.from visits the holes of a sparse list, which map skips.
            const files = Array.from(paths, (path) =>
                mediaPath(core, fn, path, 'video'),
            );
            const timing = playback(fn, config);
            const def: VideoSourceDef = {
                kind: 'playlist',
                path: '',
                paths: files,
                ...timing,
            };
            return withVideoFile(
                core,
                fn,
                source(def, fit),
                files,
                timing,
                core.sourceIndex(def),
                'playlist',
            );
        },

        /** The live picture of a camera, as a color. */
        camera: (config?: VideoCameraConfig): VideoOutput => {
            const fit = fitOf('$v.camera', config?.fit);
            const { device } = config ?? {};
            if (
                device !== undefined &&
                (typeof device !== 'string' || device.trim() === '')
            ) {
                throw new Error(
                    `$v.camera: device must be part of a camera's name, got ${describe(device)}`,
                );
            }
            return source(
                { kind: 'camera', path: '', ...(device ? { device } : {}) },
                fit,
            );
        },

        /** The live picture of a display, as a color. */
        screen: (config?: VideoScreenConfig): VideoOutput => {
            const fit = fitOf('$v.screen', config?.fit);
            const { display } = config ?? {};
            if (
                display !== undefined &&
                (!Number.isInteger(display) || display < 1)
            ) {
                throw new Error(
                    `$v.screen: display must be a whole number from 1, got ${describe(display)}`,
                );
            }
            return source(
                {
                    kind: 'screen',
                    path: '',
                    ...(display !== undefined && display !== 1
                        ? { display }
                        : {}),
                },
                fit,
            );
        },
    };
}
