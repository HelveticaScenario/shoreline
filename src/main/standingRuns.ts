import type { Synthesizer } from '@modular/core';
import type { StandingRun, StandingRunsRequest } from '../shared/ipcTypes';
import type { VuMeterDef } from '../shared/dsl/vuMeterTypes';
import type { CommittedSlots } from './committedSlots';
import { executeResultOf } from './executeResult';
import type { LspSupervisor } from './languageService/supervisor';

/**
 * Reads the runs the engine plays and holds for their bar, as a window that
 * did not start them shows them: with every mute and solo click since, and
 * their locations in the text its editor holds.
 */
export function createStandingRunsReader({
    committedSlots,
    lspSupervisor,
    synth,
}: {
    committedSlots: CommittedSlots;
    lspSupervisor: Pick<LspSupervisor, 'updateRunRecords'>;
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
        const standing = committedSlots.standing(
            lastAppliedUpdateId,
            lastCancelledUpdateId,
        );
        return standing.map(({ run, source, sourceId, updateId, waiting }) => {
            const { moduleIdRemap, sub } = run;
            if (editor && editor.sourceId === sourceId) {
                sub.remapForEditor(editor.source);
                lspSupervisor.updateRunRecords({
                    mono: sub.execution.moduleChannels,
                    outputs: sub.execution.outputResolutions,
                    uri: editor.uri,
                    version: editor.version,
                });
            }
            const result = executeResultOf(
                sub.execution,
                { errors: [], moduleIdRemap, queued: waiting, updateId },
                sub,
            );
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
