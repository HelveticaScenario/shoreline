import {
    isPictureNumber,
    NO_PICTURE_NUMBER_MESSAGE,
    NOT_AN_EDGE_MESSAGE,
    pictureNumberMessage,
} from '@shoreline/lang';
import { MAX_FRAME_DELAYS } from '../../../shared/video/videoGraph';
import { FRAME_EDGES } from '../../../shared/video/videoMix';
import { VideoOutput } from './VideoOutput';
import {
    describe,
    type VideoCore,
    type VideoPictureConfig,
} from './videoBuilderTypes';

/**
 * The `$v` functions that read frames from a moment ago: finished pictures and
 * frame delays. Each frame that a delay keeps is a store of its own, named by the
 * call and how many frames back it reaches, so it keeps its picture from one patch
 * update to the next.
 */
export function memoryMethods(core: VideoCore) {
    return {
        /**
         * The finished picture `picture` of the previous frame, which the tracks
         * whose labels end in that number make; 0 is the screen. A numbered one is
         * transparent where none of them covers it.
         */
        src: (picture: number, config?: VideoPictureConfig): VideoOutput => {
            if (!isPictureNumber(picture)) {
                throw new Error(
                    picture === undefined
                        ? NO_PICTURE_NUMBER_MESSAGE
                        : pictureNumberMessage(describe(picture)),
                );
            }
            const edge = config?.edge;
            if (edge !== undefined && !FRAME_EDGES.includes(edge)) {
                throw new Error(
                    `${NOT_AN_EDGE_MESSAGE}, got ${describe(edge)}`,
                );
            }
            core.notePictureRead(picture);
            return core.addNode(
                'pictureRead',
                {},
                {
                    resource: { kind: 'picture', number: picture },
                    ...(edge !== undefined && { params: { edge } }),
                },
            );
        },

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
                core.storeDelay(key, delayed.value);
                delayed = core.addNode(
                    'delayRead',
                    {},
                    { resource: { kind: 'delay', key } },
                );
            }
            return delayed;
        },
    };
}
