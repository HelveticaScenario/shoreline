import type { PatchLocation } from '@shoreline/lang';

/** Module type that shows an inline EQ panel unless `ui: false`. */
export const EQ_MODULE_TYPE = '$eq';

/**
 * Frame window of the headless spectrum scope. Long enough (> 16.6 ms poll
 * cadence, with headroom for frame hitches) that 60 fps polls never overrun
 * the frame; headless scopes bypass display decimation up to 8192 samples so
 * the renderer's FFT receives full-rate audio even at 96/192 kHz.
 */
export const EQ_SPECTRUM_MS_PER_FRAME = 40;

/**
 * One EQ showing its panel, emitted by the GraphBuilder beside the patch (like
 * sliders). The panel reads the module's live params from `appliedPatch`.
 */
export interface EqPanelDef {
    /** Stable renderer key, `eq:<moduleId>`. */
    key: string;
    moduleId: string;
    /**
     * Location of the call's callee in the DSL source (`$eq`, or the `eq` of a
     * `.eq(...)` chain). Absent when several
     * EQs share the call site (a loop or helper): a source edit there would
     * rewrite every instance, so such panels act on the live graph only.
     */
    sourceLocation?: PatchLocation;
    /**
     * Location used only to place the panel's view zone. Present whenever the
     * call site is known, including shared call sites.
     */
    zoneLocation?: PatchLocation;
    /**
     * Headless scopes feeding the panel's spectrum: output lane 0 for a
     * shared section list, or lane i for per-lane list i.
     */
    spectrum: {
        moduleId: string;
        portName: string;
        lanes: number[];
        msPerFrame: number;
    };
}
