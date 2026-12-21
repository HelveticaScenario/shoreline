import { type PatchGraph, validatePatchGraph } from '@modular/core';
import schemas from '@modular/core/schemas.json';
import { executeSlotSubprograms } from './dsl/slotExecutor';
import type { SlotRegistry } from './dsl/slotRegistry';
import type {
    PatchTransport,
    PlaybackValidationResult,
} from './session/sessionTypesInternal';
import { sessionBufferUri } from './sessionPatchStaging';
import { slotsRunError, type SlotRunExecution } from './slotRunExecution';
import type { SlotRunHost } from './slotRunHost';

/** The tempo and time signature `patch` gives its clock. */
function transportOf(patch: PatchGraph): PatchTransport | undefined {
    const clock = patch.modules.find(({ id }) => id === 'ROOT_CLOCK');
    if (!clock) {
        return undefined;
    }
    const { denominator, numerator, tempo } = clock.params;
    return { denominator, numerator, tempo };
}

/**
 * The Host's run of a candidate playback merge before it commits and
 * broadcasts it: the merge it ran, the workspace assets it reads and the
 * transport it sets. A candidate that fails anywhere throws.
 */
export function createPlaybackCandidateValidator(
    { activeWorkspaceRoot }: SlotRunHost,
    {
        executeSlotsWithAssetPreload,
        executionOptions,
        lspSubprogramTranspiler,
    }: SlotRunExecution,
) {
    return async function validatePlaybackCandidate(
        bufferPath: string,
        source: string,
        committedRegistry: SlotRegistry,
        targetSlotIds?: ReadonlySet<string>,
        editorSource?: string,
    ): Promise<PlaybackValidationResult> {
        const uri = sessionBufferUri(activeWorkspaceRoot(), bufferPath);
        const signal = new AbortController().signal;
        const baseOptions = executionOptions();
        const accessedAssets = new Set<string>();
        const trackAsset = (assetPath: string) => {
            const clean = assetPath.replace(/\\/g, '/').replace(/^\/+/, '');
            if (clean && !clean.startsWith('builtin/')) {
                accessedAssets.add(clean);
            }
        };
        const sub = await executeSlotsWithAssetPreload(
            source,
            uri,
            signal,
            () =>
                executeSlotSubprograms(
                    source,
                    schemas,
                    committedRegistry,
                    lspSubprogramTranspiler(uri, signal),
                    {
                        ...baseOptions,
                        autoCommit: false,
                        editorSource,
                        loadDrawing: (drawingPath, blend) => {
                            trackAsset(drawingPath);
                            return baseOptions.loadDrawing(drawingPath, blend);
                        },
                        loadMediaAudio: (mediaPath) => {
                            trackAsset(mediaPath);
                            return baseOptions.loadMediaAudio(mediaPath);
                        },
                        loadSyx: (syxPath) => {
                            trackAsset(syxPath);
                            return baseOptions.loadSyx(syxPath);
                        },
                        loadWav: (wavPath) => {
                            trackAsset(wavPath);
                            return baseOptions.loadWav(wavPath);
                        },
                        mediaExists: (relative) => {
                            trackAsset(relative);
                            return baseOptions.mediaExists(relative);
                        },
                        targetSlotIds,
                        validatePatch: validatePatchGraph,
                    },
                ),
        );
        if (sub.status !== 'ok') {
            throw slotsRunError(source, sub);
        }
        return {
            accessedAssets: [...accessedAssets],
            plan: sub.plan,
            transport: transportOf(sub.execution.patch),
        };
    };
}
