import type { PatchLocation } from '@shoreline/lang';

/** Module type that shows an inline keyframe editor unless `ui: false`. */
export const KEYFRAMES_MODULE_TYPE = '$keyframes';

/**
 * One `$keyframes` showing its editor, emitted by the GraphBuilder beside the patch.
 * The panel reads the module's params from `appliedPatch` and its playhead
 * and cable values from the module's live state.
 */
export interface KeyframesPanelDef {
    /** Stable renderer key, `keyframes:<moduleId>`. */
    key: string;
    moduleId: string;
    /**
     * Location of the `$keyframes` callee in the DSL source. Absent when
     * several instances share the call site (a loop or helper), so the panel
     * acts on the live graph only.
     */
    sourceLocation?: PatchLocation;
    /** Location used only to place the panel's view zone. */
    zoneLocation?: PatchLocation;
}
