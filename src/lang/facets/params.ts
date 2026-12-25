import type { ModuleSchema } from '@modular/core';
import { schemasByName } from '../moduleNames';

/**
 * Resolves the positional parameter name of a call (without leading `$`, e.g.
 * `'lpf'`, `'tr808.kick'`, `'slider'`) at 0-based `argIndex`, where `isMethod`
 * is true for chained method calls (`sig.lpf(400)`) and false for direct calls
 * (`$lpf(sig, 400)`).
 */
export type FacetParamResolver = (
    callName: string,
    isMethod: boolean,
    argIndex: number,
) => string | undefined;

/**
 * Positional parameter names of the DSL's global functions and the modules it
 * builds from others, as their declarations name them.
 */
export const BUILTIN_CALL_PARAMS: Readonly<Record<string, readonly string[]>> =
    {
        $: ['source'],
        btn: ['label', 'group'],
        bus: ['process'],
        cGroup: ['label', 'params'],
        cross: ['count', 'playhead', 'range', 'curve'],
        deferred: ['lanes'],
        delay: ['input', 'time', 'opts'],
        g1: ['signals'],
        g2: ['signals'],
        g3: ['signals'],
        group: ['process'],
        hzToV: ['frequency'],
        note: ['noteName'],
        setEndOfChainCb: ['cb'],
        setGroove: ['template'],
        setMainGain: ['gain'],
        setTempo: ['tempo'],
        setTimeSignature: ['numerator', 'denominator'],
        slider: ['label', 'value', 'min', 'max', 'group'],
        super: ['freq', 'cb', 'options'],
        swing: ['ratio', 'config'],
        toggleBtn: ['label', 'initial', 'group'],
        trackTap: ['name'],
        wavMeta: ['path'],
    };

/** Positional parameter names of the chain methods, as their declarations name them. */
export const BUILTIN_METHOD_PARAMS: Readonly<
    Record<string, readonly string[]>
> = {
    add: ['offset'],
    beat: ['t', 'div'],
    cycle: ['config'],
    delay: ['time', 'opts'],
    div: ['divisor'],
    fast: ['factor'],
    glide: ['g', 'curve', 'mode'],
    mul: ['factor'],
    pianoroll: ['config'],
    pipe: ['pipeFn'],
    pipeMix: ['pipeFn', 'mix'],
    range: ['outMin', 'outMax', 'inMin', 'inMax'],
    scope: ['config'],
    slow: ['factor'],
    struct: ['boolPattern'],
    sub: ['offset'],
    track: ['options'],
    trans: ['rhs'],
    wet: ['mix'],
};

/** The parameter name the DSL itself gives a call's argument, if it names one. */
export const resolveBuiltinParamName: FacetParamResolver = (
    callName,
    isMethod,
    argIndex,
) =>
    (isMethod ? BUILTIN_METHOD_PARAMS : BUILTIN_CALL_PARAMS)[callName]?.[
        argIndex
    ];

/**
 * Builds a `FacetParamResolver` backed by Rust `ModuleSchema.positionalArgs`
 * (with automatic receiver offset for chained method calls) plus built-in DSL
 * functions and chain methods.
 */
export function createFacetParamResolver(
    schemas?: readonly ModuleSchema[] | null,
): FacetParamResolver {
    const byName =
        schemas && schemas.length > 0 ? schemasByName(schemas) : null;
    return (callName, isMethod, argIndex) => {
        const positionals = byName?.get(`$${callName}`)?.positionalArgs;
        const param =
            positionals?.[argIndex + (isMethod ? 1 : 0)]?.name ?? undefined;
        return param || resolveBuiltinParamName(callName, isMethod, argIndex);
    };
}
