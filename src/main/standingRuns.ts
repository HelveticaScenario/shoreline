import type { Synthesizer } from '@modular/core';
import type { StandingRun, StandingRunsRequest } from '../shared/ipcTypes';
import type { VuMeterDef } from '../shared/dsl/vuMeterTypes';
import { executeResultOf } from './executeResult';
import type { LspSupervisor } from './languageService/supervisor';
import type { SubmittedRuns } from './submittedRuns';

/**
 * Reads the runs the engine plays and holds for their bar, as a window that
 * did not start them shows them: with every mute and solo click since, and
 * their locations in the text its editor holds.
 */
export function createStandingRunsReader({
    lspSupervisor,
    submittedRuns,
    synth,
}: {
    lspSupervisor: Pick<LspSupervisor, 'updateRunRecords'>;
    submittedRuns: SubmittedRuns;
    synth: Pick<
        Synthesizer,
        'getTransportState' | 'isStopped' | 'mixerFlags' | 'mixerGates'
    >;
}): (request: StandingRunsRequest) => StandingRun[] {
    return ({ editor }) => {
        if (synth.isStopped()) {
            return [];
        }
        const { lastAppliedUpdateId, lastCancelledUpdateId } =
            synth.getTransportState();
        const standing = submittedRuns.standing(
            lastAppliedUpdateId,
            lastCancelledUpdateId,
        );
        return standing.map(({ run, source, sourceId, updateId, waiting }) => {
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
                queued: waiting,
                updateId,
            });
            const flags = synth.mixerFlags(updateId) ?? {};
            const meters = (result.appliedPatch?.vuMeters ??
                []) as VuMeterDef[];
            return {
                result: {
                    ...result,
                    appliedPatch: result.appliedPatch && {
                        ...result.appliedPatch,
                        vuMeters: meters.map((meter) => ({
                            ...meter,
                            ...flags[meter.key],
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
