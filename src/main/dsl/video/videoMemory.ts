import { MAX_FRAME_DELAYS } from '../../../shared/video/videoGraph';
import { VideoBuffer } from './VideoBuffer';
import { VideoOutput } from './VideoOutput';
import {
    describe,
    type VideoCore,
    type VideoFeedbackConfig,
} from './videoBuilderTypes';

/**
 * The `$v` functions that keep frames from one moment to the next: feedback
 * loops, frame buffers and frame delays. Each frame kept is a store of its own,
 * named by the call and how many frames back it reaches, so it keeps its
 * picture from one patch update to the next.
 */
export function memoryMethods(core: VideoCore) {
    const written = new Set<string>();

    /** The previous frame of store `key`, resampled through the transform in `config`. */
    const read = (
        key: string,
        config?: VideoFeedbackConfig,
        fn = '$v.buffer',
    ): VideoOutput =>
        core.addNode(
            'feedbackRead',
            core.values(fn, {
                zoom: config?.zoom ?? 1,
                rotate: config?.rotate ?? 0,
                shiftX: config?.shiftX ?? 0,
                shiftY: config?.shiftY ?? 0,
            }),
            {
                resource: { kind: 'delay', key },
                ...(config?.edge !== undefined && {
                    params: { edge: config.edge },
                }),
            },
        );

    /** Keeps `input` in store `key` for the next frame, and returns it. */
    const write = (
        key: string,
        input: VideoOutput,
        fn = '$v.buffer',
    ): VideoOutput => {
        if (!(input instanceof VideoOutput)) {
            throw new Error(
                `${fn}: write takes a video signal, got ${describe(input)}`,
            );
        }
        if (written.has(key)) {
            throw new Error(`${fn}: a buffer can be written only once`);
        }
        written.add(key);
        core.storeDelay(key, input.value);
        return input;
    };

    return {
        /**
         * Feeds a frame back into itself. `update` receives the previous frame's
         * result, resampled through the transform in `config`, and returns this
         * frame's color; `feedback` returns that color.
         */
        feedback: (
            update: (prev: VideoOutput) => VideoOutput,
            config?: VideoFeedbackConfig,
        ): VideoOutput => {
            if (typeof update !== 'function') {
                throw new Error(
                    `$v.feedback: update must be a function, got ${describe(update)}`,
                );
            }
            const key = `${core.callKey('delay')}/1`;
            const next = update(read(key, config, '$v.feedback'));
            if (!(next instanceof VideoOutput)) {
                throw new Error(
                    `$v.feedback: update must return a video signal, got ${describe(next)}`,
                );
            }
            return write(key, next, '$v.feedback');
        },

        /**
         * A frame store: signals write it, and any signal can read what it held on
         * the previous frame, so buffers can feed themselves or each other.
         */
        buffer: (): VideoBuffer =>
            new VideoBuffer(`${core.callKey('delay')}/1`, {
                readBuffer: (key, config) => read(key, config),
                writeBuffer: (key, input) => write(key, input),
            }),

        /**
         * `input` as it was `frames` frames ago; before then it is transparent
         * black. Each frame held back is a store of its own, so changing
         * `frames` keeps those both lengths have.
         */
        frameDelay: (input: VideoOutput, frames = 1): VideoOutput => {
            if (
                !Number.isInteger(frames) ||
                frames < 1 ||
                frames > MAX_FRAME_DELAYS
            ) {
                throw new Error(
                    `$v.frameDelay: frames must be a whole number from 1 to ${MAX_FRAME_DELAYS}, got ${describe(frames)}`,
                );
            }
            if (!(input instanceof VideoOutput)) {
                throw new Error(
                    `$v.frameDelay: input must be a video signal, got ${describe(input)}`,
                );
            }
            const call = core.callKey('delay');
            let delayed = input;
            for (let back = 1; back <= frames; back++) {
                const key = `${call}/${back}`;
                write(key, delayed, '$v.frameDelay');
                delayed = read(key, undefined, '$v.frameDelay');
            }
            return delayed;
        },
    };
}
