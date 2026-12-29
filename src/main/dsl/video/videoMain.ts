import {
    MAIN_FUNCTION_GIVES_NO_PICTURE_MESSAGE,
    NOT_A_MAIN_FUNCTION_MESSAGE,
    NOT_A_MAIN_OPACITY_MESSAGE,
    pictureAsLevelMessage,
    type PatchLocation,
} from '@shoreline/lang';
import type { VideoSetting } from '../../../shared/video/videoGraph';
import { VIDEO_LEVEL_RANGES } from '../../../shared/video/videoMix';
import { lineSuffix } from '../captureSourceLocation';
import { BaseCollection } from '../GraphBuilder';
import { isPicture } from './isPicture';
import { type AudioSignal, describe } from './videoBuilderTypes';
import { VideoOutput } from './VideoOutput';

/** What the patch makes of the finished screen, given as `$v.setEndOfChainCb`. */
interface MainFunction {
    call: (mix: VideoOutput) => unknown;
    location: PatchLocation | undefined;
}

/**
 * What a patch does to the finished screen: its main function, then its main
 * fader. The last call that sets either wins.
 */
export class VideoMain {
    private fader: number | VideoSetting = VIDEO_LEVEL_RANGES.opacity.default;
    private mainFunction: MainFunction | null = null;
    private isRunning = false;

    constructor(
        /** Gives a shader the live value of `signal`. */
        private readonly bind: (signal: AudioSignal) => VideoSetting,
    ) {}

    /** Whether the main function is running. */
    get running(): boolean {
        return this.isRunning;
    }

    /** The main opacity, unless a signal or a slider sets it. */
    get opacity(): number | undefined {
        return typeof this.fader === 'number' ? this.fader : undefined;
    }

    /** What sets the main opacity, when that is a signal or a slider. */
    get signal(): VideoSetting | undefined {
        return typeof this.fader === 'number' ? undefined : this.fader;
    }

    setOpacity(opacity: unknown): void {
        if (opacity instanceof BaseCollection) {
            this.fader = this.bind(opacity);
        } else if (typeof opacity === 'number' && Number.isFinite(opacity)) {
            this.fader = opacity;
        } else {
            throw new Error(
                isPicture(opacity)
                    ? pictureAsLevelMessage('opacity')
                    : `${NOT_A_MAIN_OPACITY_MESSAGE}, got ${describe(opacity)}`,
            );
        }
    }

    setFunction(cb: unknown, location: PatchLocation | undefined): void {
        if (this.isRunning) {
            throw new Error(
                '`$v.setEndOfChainCb` is not allowed in its own callback.',
            );
        }
        if (typeof cb !== 'function') {
            throw new Error(
                `${NOT_A_MAIN_FUNCTION_MESSAGE}, got ${describe(cb)}`,
            );
        }
        this.mainFunction = {
            call: cb as MainFunction['call'],
            location,
        };
    }

    /** What the main function makes of `mix()`, or null without one. */
    process(mix: () => VideoOutput): VideoOutput | null {
        if (this.mainFunction === null) return null;
        const { call, location } = this.mainFunction;
        this.isRunning = true;
        try {
            const shown = call(mix());
            if (!(shown instanceof VideoOutput)) {
                throw new Error(
                    `${MAIN_FUNCTION_GIVES_NO_PICTURE_MESSAGE}, got ${describe(shown)}${lineSuffix(location)}`,
                );
            }
            return shown;
        } finally {
            this.isRunning = false;
        }
    }
}
