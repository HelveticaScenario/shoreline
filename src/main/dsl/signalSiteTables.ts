import type { ModuleSchema } from '@modular/core';
import type {
    ModuleSiteInfo,
    SignalSiteTables,
} from '../../shared/dsl/signalSites';
import type { AssetKind } from '../../shared/assetFiles';
import { GLOBAL_ASSET_ARGUMENTS } from '../../shared/dsl/assetArguments';
import { dslModules } from '../../shared/dsl/dslModuleDocs';
import { functionName } from '../../shared/dsl/referenceDocs';
import { CHAIN_METHODS } from './chainMethods';
import { resolvableOutputs } from './outputResolution';
import { processModuleSchema, qualifiesForChain } from './paramsSchema';
import { signalParamsOf } from './signalParams';
import {
    chainedOutputsTypeName,
    qualifiedMultiOutputInterfaceName,
} from '../../shared/dsl/libTypeNames';
import { PATTERN_TYPES } from './typescriptLibGen';

/** A module the DSL builds from others; its docs say whether it chains. */
type BuiltSiteInfo = Omit<ModuleSiteInfo, 'chainable'>;

/** `$delay(input, time, { feedback })`. */
export const DELAY_SITE: BuiltSiteInfo = {
    buffers: [],
    monoOutputs: [],
    folds: [],
    inputs: { feedback: 'cv', input: 'cv', time: 'cv' },
    positional: ['input', 'time'],
    stereo: 'lift',
};

/** `$super(freq, cb, { detune, width })`: a stereo unison stack of `cb`'s voice. */
export const SUPER_SITE: BuiltSiteInfo = {
    buffers: [],
    folds: [],
    inputs: { detune: 'cv', freq: 'cv', width: 'cv' },
    monoOutputs: [],
    positional: ['freq', 'cb'],
    stereo: 'stereo',
};

/** `$cross(count, playhead, range)`: keyframes of constants, played by `playhead`. */
const CROSS_SITE: ModuleSiteInfo = {
    buffers: [],
    chainable: false,
    folds: [],
    inputs: { playhead: 'cv' },
    monoOutputs: [],
    positional: ['count', 'playhead', 'range', 'curve'],
    stereo: 'lift',
};

/** Members of a type that are mono whatever the value they hang off carries. */
const MONO_MEMBERS: SignalSiteTables['monoMembers'] = {
    // A tap's controls follow the track's fader, pan and mute, not its audio.
    TrackTap: ['active', 'level', 'panning'],
    VideoFile: ['_playhead'],
};

/**
 * The globals that are signals or make them without being a module call.
 * Patterns and panel controls are mono; `$input` pairs device channels.
 */
const GLOBAL_CHANNELS: SignalSiteTables['globals'] = {
    $: 'mono',
    $arrange: 'mono',
    $btn: 'mono',
    $c: 'collection',
    $clock: 'mono',
    $input: 'stereo',
    $inputMono: 'mono',
    $r: 'collection',
    $slider: 'mono',
    $toggleBtn: 'mono',
};

/** The params of `schema` that take a `$buffer`. */
function bufferParams(schema: ModuleSchema): string[] {
    const properties = (
        schema.paramsSchema as {
            properties?: Record<string, { $ref?: string }>;
        }
    ).properties;
    return Object.entries(properties ?? {})
        .filter(([, property]) => property.$ref === '#/$defs/Buffer')
        .map(([name]) => name);
}

const BUILT_SITES: Record<string, BuiltSiteInfo> = {
    $delay: DELAY_SITE,
    $super: SUPER_SITE,
};

/** A site for each module the DSL builds, chaining as its docs say. */
function builtModuleSites(
    schemas: ModuleSchema[],
): Record<string, ModuleSiteInfo> {
    return Object.fromEntries(
        dslModules(schemas).map((fn) => {
            const name = functionName(fn);
            const site = BUILT_SITES[name];
            if (!site) {
                throw new Error(`No signal site for ${name}`);
            }
            return [name, { ...site, chainable: Boolean(fn.chainable) }];
        }),
    );
}

/**
 * Describe the DSL to the editor's signal-site collector, in the names the
 * generated lib and the runtime use.
 */
export function buildSignalSiteTables(
    schemas: ModuleSchema[],
): SignalSiteTables {
    const tables: SignalSiteTables = {
        assets: { ...GLOBAL_ASSET_ARGUMENTS },
        chainMethods: CHAIN_METHODS,
        globals: GLOBAL_CHANNELS,
        modules: {
            $cross: CROSS_SITE,
            ...builtModuleSites(schemas),
        },
        monoMembers: MONO_MEMBERS,
        // A pattern is the `$cycle` that plays it, which is mono.
        monoTypes: [...PATTERN_TYPES],
        roots: {},
    };

    for (const schema of schemas) {
        const processed = processModuleSchema(schema);
        const { flat, nested } = signalParamsOf(schema, processed);
        tables.modules[schema.name] = {
            buffers: bufferParams(schema),
            chainable: qualifiesForChain(processed),
            monoOutputs: (schema.outputs ?? [])
                .filter((output) => output.mono)
                .map((output) => output.name),
            // A mono module folds every signal it reads, nested ones too.
            folds: [
                ...(schema.signalParams ?? [])
                    .filter((param) => param.fold)
                    .map((param) => param.name),
                ...nested
                    .filter(
                        (param) =>
                            schema.stereo === 'mono' ||
                            schema.nestedFolds.includes(param.name),
                    )
                    .map((param) => param.name),
            ],
            inputs: Object.fromEntries([
                ...flat.map((p) => [p.name, p.inputClass] as const),
                ...nested.map((p) => [p.name, 'cv'] as const),
            ]),
            positional: (schema.positionalArgs ?? []).map((p) => p.name),
            stereo: schema.stereo as ModuleSiteInfo['stereo'],
        };
        const assets: Record<number, AssetKind> = {};
        (schema.positionalArgs ?? []).forEach(({ name }, index) => {
            const param = processed.params.find((p) => p.name === name);
            if (param?.isWavInput) {
                assets[index] = 'wav';
            } else if (param?.isDx7VoiceInput) {
                assets[index] = 'syx';
            } else if (param?.isDrawingInput) {
                assets[index] = 'drawing';
            }
        });
        if (Object.keys(assets).length > 0) {
            tables.assets[schema.name] = assets;
        }
        if ((schema.outputs ?? []).length > 1) {
            const outputs = resolvableOutputs(schema);
            tables.roots[qualifiedMultiOutputInterfaceName(schema)] = outputs;
            // Chained, the module is typed by its own alias.
            tables.roots[chainedOutputsTypeName(schema)] = outputs;
        }
        // A pattern is the root of its `$cycle`.
        if (schema.name === '$cycle') {
            for (const type of PATTERN_TYPES) {
                tables.roots[type] = resolvableOutputs(schema);
            }
        }
    }
    return tables;
}
