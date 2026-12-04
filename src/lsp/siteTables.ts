import type { ModuleSchema } from '@modular/core';
import { oncePer } from '@shoreline/lang';
import { resolvableOutputs } from '../main/dsl/outputResolution';
import {
    processModuleSchema,
    qualifiesForChain,
} from '../main/dsl/paramsSchema';
import { signalParamsOf } from '../main/dsl/signalParams';
import type { AssetKind } from '../shared/assetFiles';
import { GLOBAL_ASSET_ARGUMENTS } from '../shared/dsl/assetArguments';
import { dslModules } from '../shared/dsl/dslModuleDocs';
import {
    PATTERN_TYPES,
    chainedOutputsTypeName,
    qualifiedMultiOutputInterfaceName,
} from '../shared/dsl/libTypeNames';
import { functionName } from '../shared/dsl/referenceDocs';
import {
    CROSS_SITE,
    DELAY_SITE,
    SUPER_SITE,
    type BuiltSiteInfo,
    type ModuleSiteInfo,
    type SignalSiteTables,
} from '../shared/dsl/signalSites';

const BUILT_SITES: Record<string, BuiltSiteInfo> = {
    $delay: DELAY_SITE,
    $super: SUPER_SITE,
};

/** A site for each module the DSL builds, chaining as its docs say. */
function builtModuleSites(
    schemas: readonly ModuleSchema[],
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
 * Describes the DSL to the signal-site collector, in the names the generated
 * lib and the runtime use.
 */
function buildSignalSiteTables(
    schemas: readonly ModuleSchema[],
): SignalSiteTables {
    const tables: SignalSiteTables = {
        assets: { ...GLOBAL_ASSET_ARGUMENTS },
        modules: {
            $cross: CROSS_SITE,
            ...builtModuleSites(schemas),
        },
        roots: {},
    };

    for (const schema of schemas) {
        const processed = processModuleSchema(schema);
        const { flat, nested } = signalParamsOf(schema, processed);
        tables.modules[schema.name] = {
            buffers: processed.params
                .filter((param) => param.def === 'Buffer')
                .map((param) => param.name),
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
            if (param?.def === 'Wav') {
                assets[index] = 'wav';
            } else if (param?.def === 'Dx7Voice') {
                assets[index] = 'syx';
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

export const signalSiteTablesOf = oncePer(buildSignalSiteTables);
