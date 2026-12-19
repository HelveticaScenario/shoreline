import { pathToFileURL } from 'node:url';
import * as path from 'path';
import { validatePatchGraph } from '@modular/core';
import schemas from '@modular/core/schemas.json';
import { executeSlotSubprograms } from './dsl/slotExecutor';
import type { SlotRegistry } from './dsl/slotRegistry';
import type { PlaybackValidationResult } from './session/sessionTypesInternal';
import { slotsRunError, type SlotRunExecution } from './slotRunExecution';
import type { SlotRunHost } from './slotRunHost';

/**
 * The Host's run of a candidate playback merge before it commits and
 * broadcasts it: the slots that fail at runtime, and the workspace assets the
 * run reads.
 */
export function createPlaybackCandidateValidator(
    { activeWorkspaceRoot, buildExecutionOptions }: SlotRunHost,
    { executeSlotsWithAssetPreload, lspSubprogramTranspiler }: SlotRunExecution,
) {
    return async function validatePlaybackCandidate(
        bufferPath: string,
        source: string,
        committedRegistry: SlotRegistry,
        targetSlotIds?: ReadonlySet<string>,
    ): Promise<PlaybackValidationResult> {
        const root = activeWorkspaceRoot();
        const uri = root
            ? pathToFileURL(path.join(root, bufferPath)).href
            : undefined;
        const signal = new AbortController().signal;
        const baseOptions = buildExecutionOptions();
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
        const runtimeErrors = new Map<string, string>();
        for (const status of sub.slotStatuses) {
            if (status.reason === 'runtime_error') {
                runtimeErrors.set(status.id, status.message ?? status.reason);
            }
        }
        return {
            accessedAssets: [...accessedAssets],
            plan: sub.plan,
            runtimeErrors,
        };
    };
}
