import type { AuditionMark } from '../../shared/auditionTypes';
import type { DSLExecuteResult } from '../../shared/ipcTypes';
import { NO_PATCH_UI, type PatchUi } from '../app/patchUi';

const noPanels = () => ({
    decorations: null,
    defs: [],
    model: null,
    moduleIdRemap: {},
    params: new Map(),
});

/**
 * What an audition puts on screen while it plays from buffer `bufferId`:
 * nothing. Its controls, scopes and tracks belong to the node's text, which
 * the editor does not show.
 */
export function auditionUi(bufferId: string, sourceId: string | null): PatchUi {
    return {
        ...NO_PATCH_UI,
        bufferId,
        eqPanels: noPanels(),
        interpolationResolutions: undefined,
        keyframesPanels: noPanels(),
        mixerGates: {},
        sourceId,
        vuAnchors: null,
        vuOutputs: [],
    };
}

/** Why an audition did not play, as a plain message: its errors sit at
 *  positions in the node's text, not the editor's. */
export function auditionFailure(
    mark: AuditionMark,
    result: DSLExecuteResult,
): string {
    const reason =
        result.errorMessage ??
        result.errors?.map((e) => e.message).join('\n') ??
        'the patch did not apply';
    return `Couldn't play ${mark.label}: ${reason || 'the patch did not apply'}`;
}
