/**
 * Runs a patch's track labels. Each label lowers to
 * `const __sl_tN = __sl_track(N, name, opts, expr)`, so the run hands each
 * track's signal to `__sl_track` and each track's name becomes a global tap
 * getter the rest of the patch can read.
 */
import vm from 'node:vm';
import {
    SL_TRACK_FN,
    type TrackCallSpan,
    type TrackLabel,
} from '@shoreline/lang';
import { RECEIVER_SLOT } from '../../shared/dsl/outputResolutionRule';
import { lineSuffix, withSourceLocation } from './captureSourceLocation';
import { type GraphBuilder, markTrackBinding } from './GraphBuilder';
import type { PatchPositions } from './patchPositions';
import { createTrackTap } from './trackTap';

export interface RuntimeTrackEntry {
    track: TrackLabel;
    span: TrackCallSpan;
}

export interface TrackLabelProgram {
    /** Define `__sl_track` and the track names on the patch's global. */
    install(sandbox: vm.Context, builder: GraphBuilder): void;
}

/** The labels of a lowered patch, wired to `positions` for runtime locations. */
export function trackLabelProgram(
    tracks: readonly RuntimeTrackEntry[],
    positions: PatchPositions,
): TrackLabelProgram {
    const install = (sandbox: vm.Context, builder: GraphBuilder): void => {
        const builtins = new Set(
            vm.runInContext(
                'Object.getOwnPropertyNames(globalThis)',
                sandbox,
            ) as string[],
        );
        for (const { track, span } of tracks) {
            const { name } = track;
            if (name in sandbox || builtins.has(name)) {
                const loc = positions.runtimeLocationForLoweredOffset(
                    span.virtualStart,
                );
                throw new Error(
                    `track ${name} has the name of a DSL global, so it cannot be bound${lineSuffix(loc)}`,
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
        Object.defineProperty(sandbox, SL_TRACK_FN, {
            configurable: false,
            enumerable: false,
            value: (
                index: number,
                _name: string,
                _opts: unknown,
                value: unknown,
            ) => {
                const entry = tracks[index];
                if (!entry) {
                    return value;
                }
                const { track, span } = entry;
                const valueLoc = positions.runtimeLocationForLoweredOffset(
                    span.bodyVirtualStart,
                );
                const labelLoc = positions.runtimeLocationForLoweredOffset(
                    span.virtualStart,
                );
                withSourceLocation(valueLoc, () =>
                    builder.outputResolver.withCall(
                        [[RECEIVER_SLOT, value, 'cv']],
                        () => builder.addTrack(track, value, labelLoc),
                    ),
                );
                return value;
            },
            writable: false,
        });
    };
    return { install };
}
