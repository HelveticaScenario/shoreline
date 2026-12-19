import type { DSLExecutionResult } from './executor';

/** The result of a run whose `skipFinalize` stopped it before `toPatch()`. */
export function skippedExecutionResult(): DSLExecutionResult {
    return {
        buttons: [],
        callEndLines: {},
        eqPanels: [],
        interpolationResolutions: {},
        keyframesPanels: [],
        moduleChannels: [],
        outputResolutions: [],
        patch: { modules: [], scopes: [], vuMeters: [] },
        pianorolls: [],
        sliders: [],
        sourceLocationMap: new Map(),
        video: null,
        videoPreviews: [],
    };
}
