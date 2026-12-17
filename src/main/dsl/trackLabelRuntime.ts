/**
 * Runs a patch's track labels. Each label lowers to
 * `const __sl_tN = __sl_track(N, expr)`, or `__sl_mixer` where its value always
 * gives a bus or a group, so the run hands each track's value to
 * one of them and each track's name becomes a global tap getter the rest of
 * the patch can read.
 */
import vm from 'node:vm';
import {
    SL_IN_FN,
    SL_MIXER_FN,
    SL_TRACK_FN,
    SL_VOID_FN,
    unwrittenMixerMessage,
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

/** Defines `__sl_track` and the track names on the patch's global. */
export function installTracks(
    sandbox: vm.Context,
    builder: GraphBuilder,
    tracks: readonly TrackCallSpan[],
    positions: PatchPositions,
): void {
    const builtins = new Set(
        vm.runInContext(
            'Object.getOwnPropertyNames(globalThis)',
            sandbox,
        ) as string[],
    );
    for (const {
        label: { name },
        labelStart,
    } of tracks) {
        if (name in sandbox || builtins.has(name)) {
            throw new Error(
                `track ${name} has the name of a DSL global, so it cannot be bound${lineSuffix(positions.at(labelStart))}`,
            );
        }
        Object.defineProperty(sandbox, name, {
            configurable: false,
            enumerable: false,
            get: () => {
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
    }
    // `__sl_mixer` takes the tracks whose value the patch reads as always a
    // bus or a group, and `__sl_track` every other.
    for (const [fn, written] of [
        [SL_TRACK_FN, false],
        [SL_MIXER_FN, true],
    ] as const) {
        Object.defineProperty(sandbox, fn, {
            configurable: false,
            enumerable: false,
            value: (index: number, value: unknown) => {
                const { label, labelStart, valueStart } = tracks[index];
                withSourceLocation(positions.at(valueStart), () => {
                    const mixer = mixerOf(value);
                    if (mixer && !written) {
                        throw new Error(unwrittenMixerMessage(mixer));
                    }
                    builder.withBinding(label.name, () =>
                        builder.outputResolver.withCall(
                            [[RECEIVER_SLOT, value, 'cv']],
                            () =>
                                builder.addTrack(
                                    label,
                                    value,
                                    positions.at(labelStart),
                                ),
                        ),
                    );
                });
                return value;
            },
            writable: false,
        });
    }
    Object.defineProperty(sandbox, SL_IN_FN, {
        configurable: false,
        enumerable: false,
        value: <T>(name: string, fn: () => T): T =>
            builder.withBinding(name, fn),
        writable: false,
    });
    Object.defineProperty(sandbox, SL_VOID_FN, {
        configurable: false,
        enumerable: false,
        value: <T>(name: string, callStart: number, fn: () => T): void => {
            const result = builder.withBinding(name, fn);
            if (result !== undefined) {
                throw new Error(
                    `Top-level call to ${name} must return void in .sl2; assign it to a track or const${lineSuffix(positions.at(callStart))}`,
                );
            }
        },
        writable: false,
    });
}

/** Whether `value` is a bus or a group, or the `.track()` of one. */
function mixerOf(value: unknown): 'bus' | 'group' | null {
    const labelled = value instanceof Track ? value.source : value;
    if (labelled instanceof Bus) {
        return 'bus';
    }
    return labelled instanceof Group ? 'group' : null;
}
