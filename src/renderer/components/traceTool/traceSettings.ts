import type { TraceCurves, TraceOptions, TraceRegions } from '@modular/core';

/** Every control in the trace tool, as the musician sets it. */
export interface TraceSettings {
    /** Longest side the picture is shrunk to before tracing, in pixels. */
    resolution: number;
    /** Swaps light and dark, so light lines on a dark ground trace as lines. */
    invert: boolean;
    regions: TraceRegions;
    threshold: number;
    adaptive: boolean;
    adaptiveSensitivity: number;
    detail: number;
    colourPrecision: number;
    layerDifference: number;
    speckle: number;
    curves: TraceCurves;
    cornerThreshold: number;
    lengthThreshold: number;
    spliceThreshold: number;
    /** 0 is off. */
    simplify: number;
    minStrokeLength: number;
    /** 0 keeps every stroke. */
    maxStrokes: number;
}

export const DEFAULT_TRACE_SETTINGS: TraceSettings = {
    adaptive: false,
    adaptiveSensitivity: 15,
    colourPrecision: 6,
    cornerThreshold: 60,
    curves: 'spline',
    detail: 128,
    invert: false,
    layerDifference: 16,
    lengthThreshold: 4,
    maxStrokes: 0,
    minStrokeLength: 0,
    regions: 'lines',
    resolution: 1024,
    simplify: 0,
    speckle: 4,
    spliceThreshold: 45,
    threshold: 128,
};

export function traceOptions(settings: TraceSettings): TraceOptions {
    return {
        adaptive: settings.adaptive,
        adaptiveSensitivity: settings.adaptiveSensitivity,
        adaptiveWindow: 0,
        colourPrecision: settings.colourPrecision,
        cornerThreshold: settings.cornerThreshold,
        curves: settings.curves,
        detail: settings.detail,
        layerDifference: settings.layerDifference,
        lengthThreshold: settings.lengthThreshold,
        maxStrokes: settings.maxStrokes > 0 ? settings.maxStrokes : undefined,
        minStrokeLength: settings.minStrokeLength,
        regions: settings.regions,
        simplify: settings.simplify > 0 ? settings.simplify : undefined,
        speckle: settings.speckle,
        spliceThreshold: settings.spliceThreshold,
        threshold: settings.threshold,
    };
}

/** The SVG a picture's drawing is saved as, beside the picture. */
export function tracedSvgPath(picturePath: string): string {
    const slash = picturePath.lastIndexOf('/');
    const dot = picturePath.lastIndexOf('.');
    const stem = dot > slash ? picturePath.slice(0, dot) : picturePath;
    return `${stem}.trace.svg`;
}

/** Escapes a workspace path for a single-quoted JS string literal (`'/...'`). */
export function quoteAssetPath(svgPath: string): string {
    return `'/${svgPath.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

/** A patch that draws the SVG at workspace path `svgPath` on a scope. */
export function tracedSvgSnippet(svgPath: string): string {
    return [
        `const pen = $svg(${quoteAssetPath(svgPath)}, $ramp('20hz'))`,
        'beam: $v.scopeXY(pen)',
    ].join('\n');
}
