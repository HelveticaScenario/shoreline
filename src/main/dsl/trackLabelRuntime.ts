/**
 * Runs a patch's track labels. A label lowers to `name: __track(i, expr)`
 * (lowerPatch.ts), so the run hands each track's signal to `__track` with the
 * track's index, and each track's name becomes a global the rest of the patch
 * reads.
 */
import vm from 'node:vm';

import { RECEIVER_SLOT } from '../../shared/dsl/outputResolutionRule';
import { type LoweredTrack, TRACK_CALL } from '../../shared/dsl/lowerPatch';
import { FIRST_LINE_COLUMN_OFFSET } from '../../shared/dsl/spanTypes';
import { lineSuffix, withSourceLocation } from './captureSourceLocation';
import { type GraphBuilder, markTrackBinding } from './GraphBuilder';
import { createTrackTap } from './trackTap';

export interface TrackLabelProgram {
    /** Define `__track` and the track names on the patch's global. */
    install(sandbox: vm.Context, builder: GraphBuilder): void;
}

/** Where V8 would report `offset` of `body`, the text that runs. */
function capturedLocation(
    body: string,
    offset: number,
): { line: number; column: number } {
    const before = body.slice(0, offset);
    const line = before.split('\n').length;
    const column = offset - before.lastIndexOf('\n');
    return {
        column: column + (line === 1 ? FIRST_LINE_COLUMN_OFFSET : 0),
        line,
    };
}

/** The labels of `body`, a lowered patch's body that declares `tracks`. */
export function trackLabelProgram(
    body: string,
    tracks: readonly LoweredTrack[],
): TrackLabelProgram {
    const install = (sandbox: vm.Context, builder: GraphBuilder): void => {
        const builtins = new Set(
            vm.runInContext(
                'Object.getOwnPropertyNames(globalThis)',
                sandbox,
            ) as string[],
        );
        for (const { track, bodyLabelStart } of tracks) {
            const { name } = track;
            if (name in sandbox || builtins.has(name)) {
                throw new Error(
                    `track ${name} has the name of a DSL global, so it cannot be bound${lineSuffix(capturedLocation(body, bodyLabelStart))}`,
                );
            }
            Object.defineProperty(sandbox, name, {
                configurable: false,
                enumerable: false,
                // The name reads as the track's tap, whether or not its
                // label has run. Marked with the name, it is what `sends`
                // takes to reach a bus track. Each read is a tap of its own,
                // so an error in reading it names the line that read it.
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
        Object.defineProperty(sandbox, TRACK_CALL, {
            configurable: false,
            enumerable: false,
            value: (index: number, value: unknown) => {
                const { track, bodyLabelStart, bodyValueStart } = tracks[index];
                // A module root read as the track's signal is recorded where
                // the signal is written, as a chain method records its
                // receiver.
                withSourceLocation(capturedLocation(body, bodyValueStart), () =>
                    builder.outputResolver.withCall(
                        [[RECEIVER_SLOT, value, 'cv']],
                        () =>
                            builder.addTrack(
                                track,
                                value,
                                capturedLocation(body, bodyLabelStart),
                            ),
                    ),
                );
            },
            writable: false,
        });
    };
    return { install };
}
