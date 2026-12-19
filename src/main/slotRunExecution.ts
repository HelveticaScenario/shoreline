import type { AssetManifestEntry } from '../shared/sessionTypes';
import { patchRefusal } from './dsl/patchRefusal';
import type {
    SlotSubprogramResult,
    SlotSubprogramTranspiler,
} from './dsl/slotExecutor';
import {
    extractPreloadAssetTargets,
    mapConcurrent,
} from './session/assetHelpers';
import type { SlotRunHost } from './slotRunHost';

const ASSET_LOAD_TIMEOUT_RE =
    /timed out after \d+(?:\.\d+)?s, .*loading (?:WAV|SVG)/;
const MAX_DYNAMIC_ASSET_RETRIES = 8;

/** The error a slot run that did not produce a patch throws. */
export function slotsRunError(
    source: string,
    sub: Exclude<SlotSubprogramResult, { status: 'ok' }>,
): Error {
    if (sub.status === 'unavailable') {
        return new Error(`Could not compile this patch. ${sub.reason}`);
    }
    if (sub.diagnostics.length > 0) {
        return patchRefusal(source, sub.diagnostics);
    }
    return new Error(
        sub.slotErrors.map((e) => e.message).join('\n') ||
            'Patch could not run',
    );
}

function isAssetLoadTimeoutResult(sub: SlotSubprogramResult): boolean {
    if (sub.status === 'unavailable') {
        return false;
    }
    return sub.slotErrors.some((e) => ASSET_LOAD_TIMEOUT_RE.test(e.message));
}

/** Compiling and asset loading shared by every slot run. */
export function createSlotRunExecution({
    activeWorkspaceRoot,
    lspSupervisor,
    synth,
}: SlotRunHost) {
    function lspSubprogramTranspiler(
        uri: string | undefined,
        signal: AbortSignal,
    ): SlotSubprogramTranspiler {
        return {
            async transpile(loweredCode: string) {
                const res = await lspSupervisor.compileForRuntime(
                    { preLowered: true, source: loweredCode, uri },
                    signal,
                );
                if (res.status !== 'ok') {
                    return res;
                }
                return {
                    jsCode: res.compiled.jsCode,
                    sourceMapText: res.compiled.sourceMapText,
                    status: 'ok' as const,
                };
            },
        };
    }

    /**
     * Pre-decode static WAV, media-audio, and SVG asset references off the main
     * thread via libuv's worker pool before `node:vm` runs. Prevents both the 5s
     * VM timeout and main-thread event-loop stalls (which can drop Hyperswarm
     * session connections during slow cold-disk decodes).
     */
    async function preloadAssetsForSource(
        source: string,
        signal?: AbortSignal,
    ): Promise<void> {
        const targets = extractPreloadAssetTargets(source);
        if (targets.length === 0 || signal?.aborted) {
            return;
        }
        const root = activeWorkspaceRoot();
        if (root) {
            synth.setWavWorkspace(root);
        }
        await mapConcurrent(targets, 2, async (target) => {
            if (signal?.aborted) {
                return;
            }
            try {
                if (target.kind === 'wav') {
                    await synth.preloadWav(target.path);
                } else if (target.kind === 'drawing') {
                    await synth.preloadDrawing(target.path, true);
                } else if (target.kind === 'mediaAudio' && root) {
                    await synth.preloadMediaAudio(target.path);
                }
            } catch {
                // Best-effort preload; missing/corrupt files surface with full
                // source locations during DSL execution.
            }
        });
    }

    async function executeSlotsWithAssetPreload(
        source: string,
        uri: string | undefined,
        signal: AbortSignal,
        runOnce: () => Promise<SlotSubprogramResult>,
    ): Promise<SlotSubprogramResult> {
        await preloadAssetsForSource(source, signal);
        if (signal.aborted) {
            throw new Error('Cancelled');
        }
        for (let attempt = 0; ; attempt++) {
            const wavCountBefore = synth.getWavCacheSnapshot().length;
            const sub = await runOnce();
            if (
                attempt < MAX_DYNAMIC_ASSET_RETRIES &&
                !signal.aborted &&
                isAssetLoadTimeoutResult(sub) &&
                synth.getWavCacheSnapshot().length > wavCountBefore
            ) {
                // Dynamic asset path finished decoding and is now cached; yield to
                // the event loop so network keepalives drain, then continue.
                await new Promise<void>((resolve) => setImmediate(resolve));
                continue;
            }
            return sub;
        }
    }

    /** Decodes a mirrored session asset into the engine's cache ahead of a run. */
    async function prewarmAsset(entry: AssetManifestEntry): Promise<void> {
        const rel = entry.path.replace(/^\/+/, '');
        const rooted = `/${rel}`;
        const root = activeWorkspaceRoot();
        if (root) {
            synth.setWavWorkspace(root);
        }
        try {
            if (entry.kind === 'wav') {
                await synth.preloadWav(rooted);
            } else if (entry.kind === 'drawing') {
                await synth.preloadDrawing(rooted, true);
            } else if (entry.kind === 'video' && root) {
                await synth.preloadMediaAudio(rel);
            }
        } catch {
            // Best-effort pre-warm; actual DSL execution surfaces decode errors.
        }
    }

    return {
        executeSlotsWithAssetPreload,
        lspSubprogramTranspiler,
        prewarmAsset,
    };
}

export type SlotRunExecution = ReturnType<typeof createSlotRunExecution>;
