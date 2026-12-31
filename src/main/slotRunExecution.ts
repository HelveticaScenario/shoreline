import { validatePatchGraph } from '@modular/core';
import schemas from '@modular/core/schemas.json';
import type { AssetManifestEntry } from '../shared/sessionTypes';
import {
    executePatch,
    type PatchExecution,
    type PatchTranspiler,
} from './dsl/patchExecution';
import { patchRefusal } from './dsl/patchRefusal';
import { mapConcurrent } from './session/assetHelpers';
import {
    extractPreloadAssetTargets,
    type PreloadAssetTarget,
} from './session/preloadAssetTargets';
import { reportRunActivity } from './runActivity';
import type { SlotRunExecutionOptions, SlotRunHost } from './slotRunHost';

const ASSET_LOAD_TIMEOUT_RE =
    /timed out after \d+(?:\.\d+)?s, .*loading (?:audio|SVG)/;
const MAX_DYNAMIC_ASSET_RETRIES = 8;

/** The error that a run of `source` which did not make a patch throws. */
export function runError(
    source: string,
    failed: Exclude<PatchExecution, { status: 'ok' }>,
): Error {
    if (failed.status === 'unavailable') {
        return new Error(`Could not compile this patch. ${failed.reason}`);
    }
    if (failed.diagnostics.length > 0) {
        return patchRefusal(source, failed.diagnostics);
    }
    return new Error(failed.errors.join('\n') || 'Patch could not run');
}

function isAssetLoadTimeout(result: PatchExecution): boolean {
    return (
        result.status === 'refused' &&
        result.errors.some((e) => ASSET_LOAD_TIMEOUT_RE.test(e))
    );
}

/** A patch to execute. */
interface ExecutionRequest {
    source: string;
    /** The language server's name for its buffer, if it has a file. */
    uri: string | undefined;
    signal: AbortSignal;
    /** The text in the editor, when it differs from `source`. */
    editorSource?: string;
    /** Workspace files it is known to read. */
    assets?: readonly AssetManifestEntry[];
    options?: SlotRunExecutionOptions;
}

/** Compiling and asset loading shared by every run. */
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

    function transpilerFor(
        uri: string | undefined,
        signal: AbortSignal,
    ): PatchTranspiler {
        return {
            transpile: (loweredCode: string) =>
                lspSupervisor.compileForRuntime(
                    { source: loweredCode, uri },
                    signal,
                ),
        };
    }

    /** The loads under way, by what each loads. */
    const loading = new Map<string, Promise<unknown>>();

    function startPreload(
        target: PreloadAssetTarget,
        root: string | null,
    ): Promise<unknown> {
        switch (target.kind) {
            case 'wav':
                return synth.preloadWav(target.path);
            case 'drawing':
                return synth.preloadDrawing(target.path, target.blend);
            case 'mediaAudio':
                return root
                    ? synth.preloadMediaAudio(target.path)
                    : Promise.resolve();
        }
    }

    /**
     * Loads `target` in the workspace at `root`. A run that replaces one still
     * loading the same file waits for that load, which cannot be stopped, so
     * updating again during a slow load does not start it over. Loading it then
     * takes no time, unless the file changed meanwhile.
     */
    async function preload(
        target: PreloadAssetTarget,
        root: string | null,
    ): Promise<unknown> {
        const key = JSON.stringify([root, target]);
        const running = loading.get(key);
        if (running) {
            await running.catch(() => {});
            return preload(target, root);
        }
        const load = startPreload(target, root).finally(() =>
            loading.delete(key),
        );
        loading.set(key, load);
        return load;
    }

    /**
     * Pre-decode the audio files, video sound and SVGs `source` names, and those of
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
                await preload(target, root);
            } catch {
                // Best-effort preload; missing/corrupt files surface with full
                // source locations during DSL execution.
            }
            done += 1;
            reportRunActivity({ done, kind: 'loadingSamples', total });
        });
    }

    /** Executes a patch once the assets it reads are decoded. */
    async function execute({
        assets = [],
        editorSource,
        options = executionOptions(),
        signal,
        source,
        uri,
    }: ExecutionRequest): Promise<PatchExecution> {
        await preloadAssetsForSource(source, signal, assets);
        if (signal.aborted) {
            throw new Error('Cancelled');
        }
        reportRunActivity({ kind: 'compiling' });
        for (let attempt = 0; ; attempt++) {
            const assetsBefore = cachedAssetCount();
            const result = await executePatch(
                source,
                schemas,
                transpilerFor(uri, signal),
                { ...options, editorSource, validatePatch: validatePatchGraph },
            );
            if (
                attempt < MAX_DYNAMIC_ASSET_RETRIES &&
                !signal.aborted &&
                isAssetLoadTimeout(result) &&
                cachedAssetCount() > assetsBefore
            ) {
                // Dynamic asset path finished decoding and is now cached; yield to
                // the event loop so network keepalives drain, then continue.
                await new Promise<void>((resolve) => setImmediate(resolve));
                continue;
            }
            return result;
        }
    }

    return { execute, executionOptions };
}

export type SlotRunExecution = ReturnType<typeof createSlotRunExecution>;
