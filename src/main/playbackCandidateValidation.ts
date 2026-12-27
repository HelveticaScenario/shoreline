import type { PatchGraph } from '@modular/core';
import type {
    PatchTransport,
    PlaybackValidationResult,
} from './session/sessionTypesInternal';
import { sessionBufferUri } from './sessionPatchStaging';
import { runError, type SlotRunExecution } from './slotRunExecution';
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
 * The Host's run of a candidate update before it broadcasts it: the workspace
 * assets it reads and the transport it sets. A candidate that fails anywhere
 * throws, naming lines of `editorSource`, the buffer it came from.
 */
export function createPlaybackCandidateValidator(
    { activeWorkspaceRoot }: SlotRunHost,
    { execute, executionOptions }: SlotRunExecution,
) {
    return async function validatePlaybackCandidate(
        bufferPath: string,
        source: string,
        editorSource: string,
    ): Promise<PlaybackValidationResult> {
        const options = executionOptions();
        const accessed = new Set<string>();
        const tracked =
            <Rest extends unknown[], Result>(
                load: (assetPath: string, ...rest: Rest) => Result,
            ) =>
            (assetPath: string, ...rest: Rest): Result => {
                const clean = assetPath.replace(/\\/g, '/').replace(/^\/+/, '');
                if (clean && !clean.startsWith('builtin/')) {
                    accessed.add(clean);
                }
                return load(assetPath, ...rest);
            };
        const result = await execute({
            editorSource,
            options: {
                ...options,
                loadDrawing: tracked(options.loadDrawing),
                loadMediaAudio: tracked(options.loadMediaAudio),
                loadSyx: tracked(options.loadSyx),
                loadWav: tracked(options.loadWav),
                mediaExists: tracked(options.mediaExists),
            },
            signal: new AbortController().signal,
            source,
            uri: sessionBufferUri(activeWorkspaceRoot(), bufferPath),
        });
        if (result.status !== 'ok') {
            throw runError(source, result);
        }
        return {
            accessedAssets: [...accessed],
            transport: transportOf(result.execution.patch),
        };
    };
}
