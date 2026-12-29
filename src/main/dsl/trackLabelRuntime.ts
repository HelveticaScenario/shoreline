/**
 * Runs a patch's track labels. Each label lowers to
 * `const __sl_tN = __sl_track(N, expr)`, or `__sl_mixer` where its value always
 * gives a bus or a group and `__sl_video` where it always gives a picture, so
 * the run hands each track's value to one of them. The name of each track
 * becomes a global tap getter the rest of the patch can read.
 */
import vm from 'node:vm';
import {
    NOT_A_PICTURE_MESSAGE,
    SL_ENTER_FN,
    SL_IN_FN,
    SL_LEAVE_FN,
    SL_MIXER_FN,
    SL_TRACK_FN,
    SL_VIDEO_FN,
    unwrittenKindMessage,
    type PatchPositions,
    type TrackCallSpan,
} from '@shoreline/lang';
import { RECEIVER_SLOT } from '../../shared/dsl/outputResolutionRule';
import { lineSuffix, withSourceLocation } from './captureSourceLocation';
import {
    Bus,
    type GraphBuilder,
    Group,
    markTrackBinding,
    Track,
} from './GraphBuilder';
import { createTrackTap } from './trackTap';
import { isPicture } from './video/isPicture';
import type { VideoGraphBuilder } from './video/VideoGraphBuilder';

/** What a track is, when it is not a plain sound. */
type TrackValueKind = NonNullable<TrackCallSpan['kind']>;

/** Defines the functions lowered code calls, and the track names on the patch's global. */
export function installTracks(
    sandbox: vm.Context,
    builder: GraphBuilder,
    videoBuilder: VideoGraphBuilder,
    tracks: readonly TrackCallSpan[],
    positions: PatchPositions,
): void {
    const builtins = new Set(
        vm.runInContext(
            'Object.getOwnPropertyNames(globalThis)',
            sandbox,
        ) as string[],
    );
    const installedNames = new Set<string>();
    const defineTrackGetter = ({
        kind,
        label: { name },
        labelStart,
    }: TrackCallSpan): void => {
        if (installedNames.has(name)) {
            return;
        }
        if (name in sandbox || builtins.has(name)) {
            throw new Error(
                `track ${name} has the name of a DSL global, so it cannot be bound${lineSuffix(positions.at(labelStart))}`,
            );
        }
        installedNames.add(name);
        Object.defineProperty(sandbox, name, {
            configurable: false,
            enumerable: false,
            get: () => {
                if (kind === 'video') {
                    return videoBuilder.trackTap(name);
                }
                const tap = createTrackTap(builder, name);
                markTrackBinding(tap, name);
                return tap;
            },
            set: () => {
                throw new Error(
                    `track ${name} is bound by its label and cannot be assigned`,
                );
            },
        });
    };
    tracks.forEach(defineTrackGetter);

    /**
     * Adds track `index`, whose value is `value`. `written` lists the kinds
     * the patch reads that value as, so any other but a sound is an error.
     */
    const addSound = (
        index: number,
        value: unknown,
        written: readonly TrackValueKind[],
    ): void => {
        const { callsTrack, label, labelStart, valueStart } = tracks[index];
        withSourceLocation(positions.at(valueStart), () => {
            const kind = kindOfValue(value);
            if (kind && !written.includes(kind)) {
                throw new Error(unwrittenKindMessage(kind));
            }
            builder.withBinding(label.name, () =>
                builder.outputResolver.withCall(
                    [[RECEIVER_SLOT, value, 'cv']],
                    () =>
                        builder.addTrack(
                            label,
                            value,
                            positions.at(labelStart),
                            callsTrack,
                        ),
                ),
            );
        });
    };
    const addPicture = (index: number, value: unknown): void => {
        const { callsTrack, label, labelStart, valueStart } = tracks[index];
        withSourceLocation(positions.at(valueStart), () => {
            if (!isPicture(value)) {
                throw new Error(NOT_A_PICTURE_MESSAGE);
            }
            builder.withBinding(label.name, () =>
                videoBuilder.addTrack(
                    label,
                    value,
                    positions.at(labelStart),
                    callsTrack,
                ),
            );
        });
    };

    for (const [fn, body] of Object.entries({
        [SL_TRACK_FN]: <T>(index: number, value: T): T => {
            addSound(index, value, []);
            return value;
        },
        [SL_MIXER_FN]: <T>(index: number, value: T): T => {
            addSound(index, value, ['bus', 'group']);
            return value;
        },
        [SL_VIDEO_FN]: <T>(index: number, value: T): T => {
            addPicture(index, value);
            return value;
        },
        [SL_ENTER_FN]: (name: string): void => builder.enterBinding(name),
        [SL_IN_FN]: <T>(name: string, run: () => T): T =>
            builder.withBinding(name, run),
        [SL_LEAVE_FN]: (): void => builder.enterBinding(null),
    })) {
        Object.defineProperty(sandbox, fn, {
            configurable: false,
            enumerable: false,
            value: body,
            writable: false,
        });
    }
}

/** What `value`, or the value of its `.track()`, is; null for a sound. */
function kindOfValue(value: unknown): TrackValueKind | null {
    if (isPicture(value)) {
        return 'video';
    }
    const labelled = value instanceof Track ? value.source : value;
    if (labelled instanceof Bus) {
        return 'bus';
    }
    return labelled instanceof Group ? 'group' : null;
}
