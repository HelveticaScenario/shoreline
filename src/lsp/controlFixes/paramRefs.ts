import type { ModuleSchema } from '@modular/core';
import type { ParamSpec } from './controlChoices';
import type { DocHints } from './docHints';
import type { Family } from './libIndex';
import type { SignalMeta } from './schemaSlots';

/** A param a control can drive, with the label base its control gets. */
export interface ParamRef {
    label: string;
    spec: ParamSpec;
    /** Whether `spec.defaultValue` is the value the call uses while the
     *  param is unset, so adding a control there keeps the sound. */
    knownDefault: boolean;
}

/** A control whose slider spans exactly its usable range. */
function closedControl(
    min: number,
    max: number,
    defaultValue: number,
): ParamSpec {
    return {
        controlMax: max,
        controlMin: min,
        defaultValue,
        maxValue: max,
        minValue: min,
        paramType: 'control',
    };
}

/** An audio crossfade (`.wet`, `.pipeMix`): 0 = dry, 5 = wet, 2.5 =
 *  equal. */
const MIX_SPEC = closedControl(0, 5, 2.5);

/** A video crossfade: 0 = the signal, 1 = the result, 0.5 = half way. */
const VIDEO_MIX_SPEC = closedControl(0, 1, 0.5);

/** Spec of a signal param nothing states a range for: a 0–5 knob with no
 *  usable range, so its unit sliders take their full span. */
const GENERIC_SPEC: ParamSpec = {
    controlMax: 5,
    controlMin: 0,
    defaultValue: 0,
    paramType: 'control',
};

const LEVEL = closedControl(0, 5, 5);

/** Where a control's spec comes from: stated here, or a module's param. */
type ControlSource = { spec: ParamSpec } | { module: string; param: string };

// `$super` passes these straight to `$unison` and `$stereoFold`, called or
// chained.
const SUPER_CONTROLS: Record<string, ControlSource> = {
    detune: { module: '$unison', param: 'spread' },
    width: { module: '$stereoFold', param: 'width' },
};

/**
 * Controls for API params whose range or default the lib's docs do not state
 * in a form docHints reads, keyed by family, callee (method name or dotted
 * function name), then param or option-member name.
 */
export const API_CONTROLS: Record<
    Family,
    Record<string, Record<string, ControlSource>>
> = {
    audio: {
        $setMainGain: { gain: { spec: LEVEL } },
        track: {
            gain: { spec: LEVEL },
            pan: { spec: closedControl(-5, 5, 0) },
            spread: { spec: { ...LEVEL, defaultValue: 0 } },
        },
        // An even duty cycle leaves the phase unwarped.
        '$phase.pwm': { width: { spec: closedControl(0, 5, 2.5) } },
        pipeMix: { mix: { spec: MIX_SPEC } },
        wet: { mix: { spec: MIX_SPEC } },
        $super: SUPER_CONTROLS,
        super: SUPER_CONTROLS,
    },
    video: {
        pipeMix: { mix: { spec: VIDEO_MIX_SPEC } },
        wet: { mix: { spec: VIDEO_MIX_SPEC } },
    },
};

/** A control for a module's param, or null for one that takes no signal. Its
 *  default is known for a required param (no unset value to keep), a gate or
 *  trigger (unset reads low) and a declared default; an optional input without
 *  one (a `rise` that follows `fall`) does not read 0 while unset. */
export function schemaParamRef(
    schema: ModuleSchema,
    name: string,
): ParamRef | null {
    const signal = schema.signalParams.find((s) => s.name === name);
    if (!signal) {
        return null;
    }
    const { required = [] } = schema.paramsSchema as { required?: string[] };
    return {
        ...signalRef(signal, name),
        ...(required.includes(name) ? { knownDefault: true } : {}),
    };
}

/** An input's `#[input]` metadata as a control spec. One without a declared
 *  default starts its control at 0. */
function specOf(
    meta: Omit<ParamSpec, 'defaultValue'> & { defaultValue?: number },
): ParamSpec {
    const { paramType, minValue, maxValue, controlMin, controlMax } = meta;
    return {
        controlMax,
        controlMin,
        defaultValue: meta.defaultValue ?? 0,
        maxValue,
        minValue,
        paramType,
    };
}

/** A control for a signal, from the `#[input]` metadata its schema carries. */
export function signalRef(meta: SignalMeta, label: string): ParamRef {
    return {
        knownDefault:
            meta.defaultValue !== undefined ||
            meta.paramType === 'gate' ||
            meta.paramType === 'trig',
        label,
        spec: specOf(meta),
    };
}

export function controlRef(
    name: string,
    source: ControlSource,
    schemaByName: ReadonlyMap<string, ModuleSchema>,
): ParamRef | null {
    if ('spec' in source) {
        return { knownDefault: true, label: name, spec: source.spec };
    }
    const module = schemaByName.get(source.module);
    const ref = module && schemaParamRef(module, source.param);
    return ref ? { ...ref, label: name } : null;
}

/** A param spec from doc-stated hints, over the generic 0–5 knob. Without
 *  a stated default it starts at 0, or the range's nearest end to 0. Its
 *  default is known when stated, or when the param is `required` (no unset
 *  value to keep) and its docs state a range, which makes it a knob rather
 *  than a signal to wire in. */
export function hintedRef(
    name: string,
    hints: DocHints,
    required = false,
): ParamRef {
    const spec: ParamSpec = hints.range
        ? closedControl(
              hints.range.min,
              hints.range.max,
              Math.min(Math.max(0, hints.range.min), hints.range.max),
          )
        : { ...GENERIC_SPEC };
    if (hints.defaultValue !== undefined) {
        spec.defaultValue = hints.defaultValue;
    }
    return {
        knownDefault:
            hints.defaultValue !== undefined ||
            (required && hints.range !== undefined),
        label: name,
        spec,
    };
}
