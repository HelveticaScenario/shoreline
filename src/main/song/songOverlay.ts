import type { DslExecuteRequest } from '../../shared/ipcTypes';
import type { Active } from './songActive';

/**
 * A buffer run of the song's patch as the song lets it play: each attached
 * slot it leaves as the song took it plays the song's text. `landed`
 * detaches, through `detach`, the slots the run changed once it played.
 */
export function overlayRequest(
    active: Active | null,
    request: DslExecuteRequest,
    detach: (patchPath: string, names: Iterable<string>) => void,
): { request: DslExecuteRequest; landed: () => void } {
    if (
        !active ||
        request.filePath !== active.patchPath ||
        request.song ||
        request.audition
    ) {
        return { landed: () => {}, request };
    }
    const overlaid = active.ownership.overlay(
        request.source,
        active.latest ?? request.source,
    );
    return {
        landed: () => detach(active.patchPath, overlaid.detaching),
        request: {
            ...request,
            editorSource: request.editorSource ?? request.source,
            source: overlaid.source,
        },
    };
}
