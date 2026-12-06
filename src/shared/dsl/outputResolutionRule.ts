/**
 * Which output of a multi-output module a bare reference to it stands for,
 * given the input it is plugged into. Shared by the DSL runtime and the
 * editor's hint collector so the two always agree.
 */

/** The `outputType` of a module output. */
export type OutputClass = 'cv' | 'pitch' | 'gate' | 'trig';

/** The fields of an output schema the rule reads. */
export interface ResolvableOutput {
    name: string;
    outputType: string;
    default?: boolean;
}

/**
 * The output class an input reads. Pitch and frequency inputs read `pitch`;
 * other continuous inputs (audio, control) read `cv`.
 */
export function paramTypeClass(paramType: string | undefined): OutputClass {
    switch (paramType) {
        case 'gate':
            return 'gate';
        case 'trig':
            return 'trig';
        case 'pitch':
        case 'frequency':
            return 'pitch';
        default:
            return 'cv';
    }
}

const NEIGHBOUR: Record<OutputClass, OutputClass> = {
    cv: 'pitch',
    gate: 'trig',
    pitch: 'cv',
    trig: 'gate',
};

/**
 * Pick the output an input of class `inputClass` takes from a module's
 * `outputs`: the default when it has that class, else the first of that class
 * in declaration order; then the same for its neighbour (`pitch` ↔ `cv`,
 * `gate` ↔ `trig`); else the default. Always returns an output of the module.
 */
export function chooseOutput(
    outputs: readonly ResolvableOutput[],
    inputClass: OutputClass,
): string {
    const fallback = outputs.find((o) => o.default) ?? outputs[0];
    if (fallback.outputType === inputClass) {
        return fallback.name;
    }
    const sameClass = outputs.find((o) => o.outputType === inputClass);
    if (sameClass) {
        return sameClass.name;
    }
    const neighbour = NEIGHBOUR[inputClass];
    if (fallback.outputType === neighbour) {
        return fallback.name;
    }
    const near = outputs.find((o) => o.outputType === neighbour);
    if (near) {
        return near.name;
    }
    return fallback.name;
}

/** The slot of a chain method's receiver. */
export const RECEIVER_SLOT = 'receiver';

/** The slot of the mix amount of `.pipeMix(fn, mix)`. */
export const MIX_SLOT = 'mix';

/** The slot of element `index` of the array at `slot`. */
export function elementSlot(slot: string, index: number): string {
    return `${slot}.${index}`;
}

/** The slot of the array an element's slot is in, if `slot` is one. */
export function arraySlotOf(slot: string): string | undefined {
    const dot = slot.lastIndexOf('.');
    return dot !== -1 && /^\d+$/.test(slot.slice(dot + 1))
        ? slot.slice(0, dot)
        : undefined;
}

/** The slot of a chain method's argument `index`. */
export function argumentSlot(index: number): string {
    return String(index);
}

/** The slot of field `key` of the options object at argument `index`. */
export function optionSlot(index: number, key: string): string {
    return `${index}.${key}`;
}

/**
 * One contextual resolution made while a patch ran, by the call at `callAnchor`
 * in the patch. `slot` names the value within that call: for a
 * module call or `$delay`, the param name or the path into a param that
 * nests signals; for a chain method, `RECEIVER_SLOT`, an `argumentSlot` or an
 * `optionSlot`; `MIX_SLOT` for the mix amount of `.pipeMix`; any of them through
 * `elementSlot` for an element of an array. `output` is the property name of
 * the chosen output.
 */
export interface OutputResolutionRecord {
    callAnchor: number;
    slot: string;
    output: string;
}
