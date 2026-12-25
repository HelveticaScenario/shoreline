import type { AssetManifestEntry } from '../shared/sessionTypes';
import { patchRefusal } from './dsl/patchRefusal';
import type {
    SlotSubprogramResult,
    SlotSubprogramTranspiler,
} from './dsl/slotExecutor';
import { mapConcurrent } from './session/assetHelpers';
import { extractPreloadAssetTargets } from './session/preloadAssetTargets';
import { reportRunActivity } from './runActivity';
import type { SlotRunExecutionOptions, SlotRunHost } from './slotRunHost';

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
    return new Error(sub.errors.join('\n') || 'Patch could not run');
}

function isAssetLoadTimeoutResult(sub: SlotSubprogramResult): boolean {
    return (
        sub.status === 'refused' &&
        sub.errors.some((e) => ASSET_LOAD_TIMEOUT_RE.test(e))
    );
}

/** Compiling and asset loading shared by every slot run. */
export function createSlotRunExecution({
    activeWorkspaceRoot,
    buildExecutionOptions,
    lspSupervisor,
    synth,
}: SlotRunHost) {
    /** Every drawing a run has traced, which the engine keeps cached. */
    const tracedDrawings = new Set<string>();

    /** The execution options of a run, noting each drawing it traces. */
    function executionOptions(): SlotRunExecutionOptions {
        const options = buildExecutionOptions();
        return {
            ...options,
            loadDrawing: (drawingPath, blend) => {
                const drawing = options.loadDrawing(drawingPath, blend);
                tracedDrawings.add(`${drawingPath}\0${blend === true}`);
                return drawing;
            },
        };
    }

    /** How many assets the engine holds decoded, which grows as a run loads new ones. */
    const cachedAssetCount = () =>
        synth.getWavCacheSnapshot().length + tracedDrawings.size;

    function lspSubprogramTranspiler(
        uri: string | undefined,
        signal: AbortSignal,
    ): SlotSubprogramTranspiler {
        return {
            transpile: (loweredCode: string) =>
                lspSupervisor.compileForRuntime(
                    { source: loweredCode, uri },
                    signal,
                ),
        };
    }

    /**
     * Pre-decode the WAVs, video sound and SVGs `source` names, and those of
     * `accessed`, off the main thread via libuv's worker pool before `node:vm`
     * runs. Prevents both the 5s VM timeout and main-thread event-loop stalls
     * (which can drop Hyperswarm session connections during slow cold-disk
     * decodes).
     */
    async function preloadAssetsForSource(
        source: string,
        signal: AbortSignal,
        accessed: readonly AssetManifestEntry[],
    ): Promise<void> {
        const targets = extractPreloadAssetTargets(source, accessed);
        if (targets.length === 0 || signal.aborted) {
            return;
        }
        const root = activeWorkspaceRoot();
        if (root) {
            synth.setWavWorkspace(root);
        }
        const total = targets.length;
        let done = 0;
        reportRunActivity({ done, kind: 'loadingSamples', total });
        await mapConcurrent(targets, 2, async (target) => {
            if (signal.aborted) {
                return;
            }
            try {
                if (target.kind === 'wav') {
                    await synth.preloadWav(target.path);
                } else if (target.kind === 'drawing') {
                    await synth.preloadDrawing(target.path, target.blend);
                } else if (target.kind === 'mediaAudio' && root) {
                    await synth.preloadMediaAudio(target.path);
                }
            } catch {
                // Best-effort preload; missing/corrupt files surface with full
                // source locations during DSL execution.
            }
            done += 1;
            reportRunActivity({ done, kind: 'loadingSamples', total });
        });
    }

    /** Runs `runOnce` once the assets of `source` and `accessed` are decoded. */
    async function executeSlotsWithAssetPreload(
        source: string,
        uri: string | undefined,
        signal: AbortSignal,
        runOnce: () => Promise<SlotSubprogramResult>,
        accessed: readonly AssetManifestEntry[] = [],
    ): Promise<SlotSubprogramResult> {
        await preloadAssetsForSource(source, signal, accessed);
        if (signal.aborted) {
            throw new Error('Cancelled');
        }
        reportRunActivity({ kind: 'compiling' });
        for (let attempt = 0; ; attempt++) {
            const assetsBefore = cachedAssetCount();
            const sub = await runOnce();
            if (
                attempt < MAX_DYNAMIC_ASSET_RETRIES &&
                !signal.aborted &&
                isAssetLoadTimeoutResult(sub) &&
                cachedAssetCount() > assetsBefore
            ) {
                // Dynamic asset path finished decoding and is now cached; yield to
                // the event loop so network keepalives drain, then continue.
                await new Promise<void>((resolve) => setImmediate(resolve));
                continue;
            }
            return sub;
        }
    }

    return {
        executeSlotsWithAssetPreload,
        executionOptions,
        lspSubprogramTranspiler,
    };
}

export type SlotRunExecution = ReturnType<typeof createSlotRunExecution>;
