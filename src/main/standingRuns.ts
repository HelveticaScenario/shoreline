import type { Synthesizer } from '@modular/core';
import type { StandingRun, StandingRunsRequest } from '../shared/ipcTypes';
import type { VuMeterDef } from '../shared/dsl/vuMeterTypes';
import { executeResultOf } from './executeResult';
import type { LspSupervisor } from './languageService/supervisor';
import type { SubmittedRuns } from './submittedRuns';

/**
 * Reads the runs the engine plays and holds for their bar, as a window that
 * did not start them shows them: with every mute and solo click since, and
 * their locations in the text its editor holds. They stand until a stop clears
 * them, also while the engine has yet to start the first of them.
 */
export function createStandingRunsReader({
    lspSupervisor,
    submittedRuns,
    synth,
}: {
    lspSupervisor: Pick<LspSupervisor, 'updateRunRecords'>;
    submittedRuns: SubmittedRuns;
    synth: Pick<Synthesizer, 'getTransportState' | 'mixerGates' | 'mixerSpec'>;
}): (request: StandingRunsRequest) => StandingRun[] {
    return ({ editor }) => {
        const { lastAppliedUpdateId, lastCancelledUpdateId } =
            synth.getTransportState();
        const standing = submittedRuns.standing(
            lastAppliedUpdateId,
            lastCancelledUpdateId,
        );
        return standing.map(({ held, waiting, ...played }) => {
            const { run, source, sourceId, updateId } = played;
            const { executed, moduleIdRemap } = run;
            const { execution } = executed;
            if (editor && editor.sourceId === sourceId) {
                executed.remapForEditor(editor.source);
                lspSupervisor.updateRunRecords({
                    mono: execution.moduleChannels,
                    outputs: execution.outputResolutions,
                    uri: editor.uri,
                    version: editor.version,
                });
            }
            const result = executeResultOf(execution, {
                errors: [],
                moduleIdRemap,
                queued: held && waiting,
                updateId,
            });
            const flags = new Map(
                synth
                    .mixerSpec(updateId)
                    ?.strips.map(({ key, mute, solo }) => [
                        key,
                        { mute, solo },
                    ]),
            );
            const meters = (result.appliedPatch?.vuMeters ??
                []) as VuMeterDef[];
            return {
                result: {
                    ...result,
                    appliedPatch: result.appliedPatch && {
                        ...result.appliedPatch,
                        vuMeters: meters.map((meter) => ({
                            ...meter,
                            ...flags.get(meter.key),
                        })),
                    },
                    mixerGates: synth.mixerGates(updateId) ?? undefined,
                },
                source,
                sourceId,
            };
        });
    };
}
