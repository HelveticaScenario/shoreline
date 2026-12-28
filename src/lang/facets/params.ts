import type { ModuleSchema } from '@modular/core';
import { VIDEO_CHAIN, VIDEO_DOCS } from '../../shared/dsl/videoDocs';
import { oncePer } from '../oncePer';
import { parseDeclaration } from '../tsDeclaration';

/** The names of a function's positional parameters, in order. */
export type ParamNames = readonly string[];

/** What a function is called on: nothing, a video signal, or something else. */
export type CallReceiver = 'none' | 'signal' | 'video';

/**
 * The names of the positional parameters of a function, or undefined if there
 * is no such function. `name` is without its leading `$` (`'lpf'`,
 * `'tr808.kick'`, `'slider'`), and a method's receiver is not among its
 * parameters: `lpf` has `input, cutoff, …` as `$lpf(sig, 400)` and `cutoff, …`
 * as `sig.lpf(400)`.
 */
export type FacetParamResolver = (
    name: string,
    receiver: CallReceiver,
) => ParamNames | undefined;

/** What starts the names of modules in a group: `$mi.chorus`, `x.mi.chorus`. */
export const MODULE_GROUPS: ReadonlySet<string> = new Set([
    'mi',
    'tr808',
    'tr909',
]);

type ParamTable = Readonly<Record<string, ParamNames>>;

/**
 * Positional parameter names of the DSL's global functions and the modules it
 * builds from others, as their declarations name them.
 */
const BUILTIN_CALL_PARAMS: ParamTable = {
    $: ['source'],
    btn: ['label', 'group'],
    buffer: ['input', 'lengthSeconds'],
    bus: ['process'],
    cGroup: ['label', 'params'],
    cross: ['count', 'playhead', 'range', 'curve'],
    deferred: ['lanes'],
    delay: ['input', 'time', 'opts'],
    'enosc.scale.custom': ['notes', 'repeatsOctave'],
    g1: ['signals'],
    g2: ['signals'],
    g3: ['signals'],
    group: ['process'],
    hzToV: ['frequency'],
    note: ['noteName'],
    'phase.bend': ['amount', 'next'],
    'phase.crush': ['amount', 'next'],
    'phase.feedback': ['amount', 'next'],
    'phase.fold': ['amount', 'next'],
    'phase.mirror': ['amount', 'next'],
    'phase.pulsar': ['amount', 'next'],
    'phase.pwm': ['width', 'next'],
    'phase.sync': ['ratio', 'next'],
    scopeXY: ['signal', 'config'],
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

/**
 * Positional parameter names of the methods that are not modules, as their
 * declarations name them: those of signals, patterns and video buffers.
 */
const BUILTIN_METHOD_PARAMS: ParamTable = {
    beat: ['t', 'div'],
    chunk: ['size'],
    concat: ['other'],
    cycle: ['config'],
    delay: ['time', 'opts'],
    fast: ['factor'],
    glide: ['g', 'curve', 'mode'],
    groove: ['groove'],
    kit: ['symbols'],
    lanes: ['lanes'],
    pianoroll: ['config'],
    pipe: ['pipeFn', 'array'],
    pipeMix: ['pipeFn', 'mix'],
    playhead: ['playhead'],
    range: ['outMin', 'outMax', 'inMin', 'inMax'],
    read: ['config'],
    ribbon: ['offset', 'length'],
    scale: ['scale'],
    scope: ['config'],
    set: ['polySignal'],
    shift: ['volts'],
    slice: ['start', 'end'],
    slow: ['factor'],
    struct: ['boolPattern'],
    super: ['cb', 'options'],
    track: ['options'],
    trans: ['rhs'],
    velocity: ['velocity'],
    wet: ['mix'],
    write: ['signal'],
};

/** A pattern method with an alignment mode, which takes what it does bare. */
const ALIGNED =
    /^(shift|trans)\.(in|out|mix|squeeze|squeezeout|reset|restart)$/;

/** Methods of a video signal that its docs table leaves out. */
const VIDEO_METHOD_PARAMS: ParamTable = {
    pipe: ['fn', 'array'],
    pipeMix: ['fn', 'mix'],
};

interface VideoFunction {
    readonly name: string;
    readonly declarations: readonly string[];
}

/** The parameter names of the functions of a table of the video docs. */
const videoParams = oncePer(
    (docs: readonly VideoFunction[]): ReadonlyMap<string, string[]> => {
        const names = new Map<string, string[]>();
        for (const { declarations, name } of docs) {
            const [declaration] = declarations;
            // A value, such as `$v.time`, has no parameters.
            if (/^\w+[<(]/.test(declaration)) {
                const { params } = parseDeclaration(declaration);
                names.set(
                    name,
                    params.map((param) => param.name),
                );
            }
        }
        return names;
    },
);

interface ModuleParams {
    /** Its positional parameters, then `config` for the rest. */
    readonly names: ParamNames;
    /** Whether it is a method of the signal that its first parameter takes. */
    readonly isMethod: boolean;
}

/** The parameters of each module, by its name without the `$`. */
const moduleParams = oncePer(
    (schemas: readonly ModuleSchema[]): ReadonlyMap<string, ModuleParams> =>
        new Map(
            schemas.map(({ name, paramsSchema, positionalArgs }) => {
                const positional = positionalArgs.map((arg) => arg.name);
                const { properties = {} } = paramsSchema as {
                    properties?: Record<string, object>;
                };
                const hasConfig = Object.keys(properties).some(
                    (key) => !positional.includes(key),
                );
                return [
                    name.replace(/^\$/, ''),
                    {
                        isMethod:
                            'x-signal' in (properties[positional[0]] ?? {}),
                        names: hasConfig
                            ? [...positional, 'config']
                            : positional,
                    },
                ];
            }),
        ),
);

/** The names of a parameter that takes the options of a call. */
const OPTIONS: ReadonlySet<string> = new Set([
    'config',
    'options',
    'opts',
    'params',
]);

/** What cannot be called without one of its options. */
const NEEDS_OPTIONS: ReadonlySet<string> = new Set(['midiCC']);

/** Whether the parameter at `index` takes options, in any order. */
export const takesOptions = (params: ParamNames, index: number): boolean =>
    OPTIONS.has(params[index]);

/** Whether the function or method `name` can do without any of its options. */
export const canLeaveOut = (name: string): boolean => !NEEDS_OPTIONS.has(name);

const own = (params: ParamTable, name: string) =>
    Object.hasOwn(params, name) ? params[name] : undefined;

/**
 * Builds a `FacetParamResolver` of the DSL's own functions and methods and the
 * modules of `schemas`.
 */
export function createFacetParamResolver(
    schemas: readonly ModuleSchema[] = [],
): FacetParamResolver {
    const modules = moduleParams(schemas);
    return (name, receiver) => {
        if (receiver === 'none') {
            return (
                own(BUILTIN_CALL_PARAMS, name) ??
                modules.get(name)?.names ??
                (name.startsWith('v.')
                    ? videoParams(VIDEO_DOCS).get(name.slice('v.'.length))
                    : undefined)
            );
        }
        if (receiver === 'video') {
            return (
                own(VIDEO_METHOD_PARAMS, name) ??
                videoParams(VIDEO_CHAIN).get(name)
            );
        }
        const module = modules.get(name);
        return (
            own(BUILTIN_METHOD_PARAMS, name.replace(ALIGNED, '$1')) ??
            (module?.isMethod ? module.names.slice(1) : undefined)
        );
    };
}
