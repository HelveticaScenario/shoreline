import type { TransportSnapshot } from '@modular/core';
import { PlayedRuns } from '../playedRuns';
import { SubmittedRuns } from '../submittedRuns';
import { submittedRun } from './submittedRun';

/** The statement declaring slider `label`, standing at `value`. */
export const sliderText = (label: string, value: number): string =>
    `const ${label} = $slider('${label}', ${value}, 0, 5)`;

/**
 * The engine's runs as `PlayedRuns` reads them, with runs a test submits and
 * settles itself. An update lands only after every one before it has landed
 * or been replaced, as in the engine.
 */
export function playedRunsWithEngine() {
    const engine = { applied: 0, cancelled: 0 };
    /** Called after each read of the engine's ids. */
    let afterRead = () => {};
    const submittedRuns = new SubmittedRuns();
    const playedRuns = new PlayedRuns(submittedRuns, {
        getTransportState: () => {
            const state = {
                lastAppliedUpdateId: engine.applied,
                lastCancelledUpdateId: engine.cancelled,
            } as TransportSnapshot;
            afterRead();
            return state;
        },
    });
    return {
        cancel: (updateId: number) => {
            engine.cancelled = updateId;
        },
        /** Stops the engine, which then plays nothing. */
        clear: () => playedRuns.clear(() => submittedRuns.clear()),
        /** The audio thread swaps in update `updateId`. */
        land: (updateId: number) => {
            engine.applied = Math.max(engine.applied, updateId);
        },
        /** The audio thread swaps in update `updateId` after `reads` more reads of its ids. */
        landAfter: (updateId: number, reads: number) => {
            let left = reads;
            afterRead = () => {
                left -= 1;
                if (left === 0) {
                    engine.applied = updateId;
                }
            };
        },
        /** Moves slider `label` of the patch playing to `value`, as a live control edit does. */
        moveSlider: (label: string, value: number) =>
            playedRuns.revise(() =>
                submittedRuns.applyLiveControl(
                    submittedRuns.played(engine.applied, engine.cancelled)
                        ?.sourceId ?? null,
                    {
                        bufferPath: 'song.sl',
                        group: [label],
                        kind: 'slider',
                        label,
                        value,
                    },
                    {},
                    engine.applied,
                    engine.cancelled,
                ),
            ),
        playedRuns,
        /** Records `source`, from `sourceId`'s buffer, as update `updateId`,
         *  `held` for its bar or not. */
        record: (
            sourceId: string,
            source: string,
            updateId: number,
            held = true,
        ) => {
            submittedRuns.record(
                sourceId,
                source,
                submittedRun(),
                updateId,
                held,
            );
            playedRuns.submitted();
        },
        /** What plays, then what waits for its bar. */
        standing: () =>
            submittedRuns.standing(engine.applied, engine.cancelled),
    };
}
