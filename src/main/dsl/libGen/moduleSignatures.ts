import type { JSONSchema } from '../../../shared/dsl/jsonSchema';
import {
    getEnumVariants,
    schemaToTypeExpr,
    type Schema,
} from '../../../shared/dsl/schemaTypeResolver';
import { EXPERIMENTAL_NOTICE } from '../../../shared/dsl/experimental';
import { multiOutputInterfaceName } from '../../../shared/dsl/libTypeNames';
import {
    formatOutputMeta,
    paramMeta,
    withMeta,
} from '../../../shared/dsl/paramRange';
import { renderDocContentJsDoc } from '../../../shared/dsl/referenceDocs';

/**
 * The type of a single output: ranged when its range is declared or set by
 * the module's own params. One whose range follows its inputs is ranged only
 * through the ranged overloads of {@link renderRangedChainMethod}.
 */
export function getOutputType(output: {
    name: string;
    bounds?: string;
}): string {
    return output.bounds === 'fixed' || output.bounds === 'params'
        ? 'CollectionWithRange'
        : 'Collection';
}

/**
 * The positional params `moduleSchema`'s output takes its range from, each
 * mapped to whether it must hold a constant, when its output can be ranged
 * by them: a single `bounds = input` output, and the first positional among
 * the tagged params, every one positional. `null` otherwise.
 */
export function rangedParams(
    moduleSchema: Schema,
): Map<string, boolean> | null {
    const outputs = moduleSchema.outputs ?? [];
    if (outputs.length !== 1 || outputs[0].bounds !== 'input') {
        return null;
    }
    const tagged = new Map(
        moduleSchema.signalParams
            .filter((param) => param.carriesBounds)
            .map((param) => [param.name, param.boundsNeedConstant]),
    );
    const positionals = (moduleSchema.positionalArgs ?? []).map((a) => a.name);
    const receiver = positionals[0];
    if (!receiver || tagged.get(receiver) !== false) {
        return null;
    }
    return [...tagged.keys()].every((name) => positionals.includes(name))
        ? tagged
        : null;
}

/**
 * `args` typed for a ranged result: `receiver` ranged, the other params
 * `tagged` names ranged or constant, or constant where they must be, and a
 * bounding param, if set, to the values that keep the range.
 */
export function rangedArgs(
    moduleSchema: Schema,
    args: string[],
    tagged: Map<string, boolean>,
    receiver: string | null,
): string[] {
    const typed = args.map((arg) => {
        const name = arg.match(/^(\w+)\??:/)?.[1];
        if (!name || !tagged.has(name)) {
            return arg;
        }
        const type =
            name === receiver
                ? 'OrArray<CollectionWithRange>'
                : tagged.get(name)
                  ? 'OrArray<ConstantSignal>'
                  : 'OrArray<RangedSignal>';
        return `${name}${arg.includes('?:') ? '?' : ''}: ${type}`;
    });
    const bounding = moduleSchema.boundingParam;
    if (!bounding) {
        return typed;
    }
    return withConfig(typed, (config) =>
        config.replace(
            new RegExp(`\\b${bounding.name}\\?: [^;}]+`),
            `${bounding.name}?: ${valuesType(bounding.values)}`,
        ),
    );
}

/**
 * Get the return type for a module factory based on its outputs
 */
export function getFactoryReturnType(moduleSchema: Schema): string {
    const outputs = moduleSchema.outputs || [];

    if (outputs.length === 0) {
        return 'void';
    } else if (outputs.length === 1) {
        return getOutputType(outputs[0]);
    }

    return multiOutputInterfaceName(moduleSchema);
}

/**
 * Param docs render as single JSDoc list items, so a doc comment wrapped over
 * several lines is joined into one.
 */
function paramDescription(description: string): string {
    return description
        .split(/\s*\r?\n\s*/)
        .filter(Boolean)
        .join(' ');
}

/** Options listed in full up to this many; beyond it, by name only. */
const MAX_DESCRIBED_OPTIONS = 8;

/**
 * A param's enum options on one line: `Options: \`a\` what a does; \`b\` …`.
 * TypeScript strips the indentation of JSDoc tag lines, so options cannot
 * nest as a list under their param.
 */
function optionsText(
    propSchema: JSONSchema,
    paramsSchema: Schema['paramsSchema'],
): string | undefined {
    const variants = getEnumVariants(propSchema, paramsSchema);
    if (!variants || !variants.some((v) => v.description)) {
        return undefined;
    }
    if (variants.length > MAX_DESCRIBED_OPTIONS) {
        return `Options: ${variants.map((v) => `\`${v.value}\``).join(', ')}.`;
    }
    const items = variants.map((v) =>
        v.description ? `\`${v.value}\` ${v.description}` : `\`${v.value}\``,
    );
    return `Options: ${items.join('; ')}.`;
}

/** The type of a signature's trailing `config` argument and whether it may be left out. */
export interface SignatureConfig {
    type: string;
    optional: boolean;
}

/** `config`'s argument as a signature lists it, typed `type`. */
export function configArg(config: SignatureConfig, type = config.type): string {
    return `config${config.optional ? '?' : ''}: ${type}`;
}

/**
 * Build the trailing `config?: { ... }` argument shared by the factory-function
 * and chain-method renderers: every non-positional param not in `omitParams`.
 * `config` is required only when some non-positional param is required.
 * Returns the config's type and the nested `@param config` doc lines.
 */
function buildConfigArg(
    moduleSchema: Schema,
    omitParams: readonly string[],
): {
    config: SignatureConfig | null;
    paramDocs: string[];
} {
    const { paramsSchema } = moduleSchema;
    const schemaProperties = paramsSchema.properties as
        Record<string, JSONSchema | undefined> | undefined;
    const schemaRequired: readonly string[] = paramsSchema.required || [];
    const positionalKeys = new Set(
        (moduleSchema.positionalArgs || []).map((a) => a.name),
    );
    const allParamKeys = Object.keys(paramsSchema.properties || {});

    const configProps: string[] = [];
    const paramDocs: string[] = [];

    for (const key of allParamKeys) {
        if (positionalKeys.has(key) || omitParams.includes(key)) {
            continue;
        }
        const propSchema = schemaProperties?.[key];
        if (!propSchema) {
            continue;
        }
        const type = schemaToTypeExpr(propSchema, paramsSchema);
        const optionalMark = schemaRequired.includes(key) ? '' : '?';
        configProps.push(`${key}${optionalMark}: ${type}`);

        const description = propSchema?.description;
        const doc = withMeta(
            description && paramDescription(description),
            paramMeta(moduleSchema, key),
        );
        const options = optionsText(propSchema, paramsSchema);
        if (doc || options) {
            paramDocs.push(
                `  - ${key} - ${[doc, options].filter(Boolean).join(' · ')}`,
            );
        }
    }

    if (configProps.length === 0) {
        return { config: null, paramDocs };
    }

    const configType = `{ ${configProps.join('; ')} }`;

    // Config is required if any non-positional param is required
    const hasRequiredConfigProps = allParamKeys.some(
        (key: string) =>
            !positionalKeys.has(key) && schemaRequired.includes(key),
    );
    return {
        config: { optional: !hasRequiredConfigProps, type: configType },
        paramDocs,
    };
}

/**
 * Build the parameter list and JSDoc lines shared by the factory-function and
 * chain-method renderers. `positionalStart` drops leading positionals (1 for
 * a chain method, whose receiver is the first argument); `leadDocLines` are
 * prepended before the module's own documentation. The module's docs
 * (`renderDocContentJsDoc`) and every `@param` are always included, so the
 * factory and chain surfaces carry identical docs and cannot drift. An
 * experimental module leads with `EXPERIMENTAL_NOTICE`, which signature help
 * shows (it omits tags), and carries an `@experimental` tag, which marks its
 * completion entries.
 */
export function buildSignature(
    moduleSchema: Schema,
    opts: {
        positionalStart: number;
        leadDocLines?: string[];
        /** Config params the signature leaves out. */
        omitParams?: readonly string[];
    },
): { args: string[]; docLines: string[]; config: SignatureConfig | null } {
    const { paramsSchema } = moduleSchema;
    const schemaProperties = paramsSchema.properties as
        Record<string, JSONSchema | undefined> | undefined;
    const schemaRequired: readonly string[] = paramsSchema.required || [];
    const positionals = (moduleSchema.positionalArgs || []).slice(
        opts.positionalStart,
    );
    const requiredness = positionals.map((a) =>
        schemaRequired.includes(a.name),
    );

    const args: string[] = [];
    const docLines: string[] = moduleSchema.experimental
        ? [EXPERIMENTAL_NOTICE, '']
        : [];
    docLines.push(...(opts.leadDocLines ?? []));
    docLines.push(
        ...renderDocContentJsDoc(moduleSchema.docs, moduleSchema.name),
    );

    for (let i = 0; i < positionals.length; i++) {
        const arg = positionals[i];
        const propSchema = schemaProperties?.[arg.name];
        const type = propSchema
            ? schemaToTypeExpr(propSchema, paramsSchema)
            : 'any';

        if (requiredness[i]) {
            args.push(`${arg.name}: ${type}`);
        } else {
            // Stay before any required arg: emit `| undefined` rather than `?`.
            const allSubsequentOptional = requiredness
                .slice(i + 1)
                .every((r) => !r);
            args.push(
                allSubsequentOptional
                    ? `${arg.name}?: ${type}`
                    : `${arg.name}: ${type} | undefined`,
            );
        }

        const description = propSchema?.description;
        const doc = withMeta(
            description && paramDescription(description),
            paramMeta(moduleSchema, arg.name),
        );
        docLines.push(doc ? `@param ${arg.name} ${doc}` : `@param ${arg.name}`);

        if (propSchema) {
            const options = optionsText(propSchema, paramsSchema);
            if (options) {
                docLines.push(options);
            }
        }
    }

    const { config, paramDocs } = buildConfigArg(
        moduleSchema,
        opts.omitParams ?? [],
    );
    if (config !== null) {
        args.push(configArg(config));
        if (paramDocs.length > 0) {
            docLines.push(`@param config Configuration object`);
            docLines.push(...paramDocs);
        } else {
            docLines.push(`@param config Configuration object`);
        }
    }
    if (moduleSchema.experimental) {
        docLines.push('@experimental');
    }

    const outputs = moduleSchema.outputs ?? [];
    // A module without a default output returns all its outputs.
    const main = outputs.find((o) => o.default);
    const doc = main && withMeta(main.description, formatOutputMeta(main));
    if (doc) {
        docLines.push(`@returns ${doc}`);
    }

    return { args, config, docLines };
}

/** The literal type of `values`, quoted as the schema's enums render. */
function valuesType(values: string[]): string {
    return values.map((value) => JSON.stringify(value)).join(' | ');
}

/** `args` with the trailing config arg passed through `edit`. */
function withConfig(
    args: string[],
    edit: (config: string) => string,
): string[] {
    if (args.length === 0 || !args[args.length - 1].startsWith('config')) {
        return args;
    }
    return [...args.slice(0, -1), edit(args[args.length - 1])];
}

/**
 * The args of `moduleSchema`'s overload for the range it declares with both
 * declaring params given, whatever its input. `null` for a module that
 * declares none.
 */
export function declaredRangeArgs(
    moduleSchema: Schema,
    args: string[],
): string[] | null {
    const declared = moduleSchema.declaredRange;
    if (!declared) {
        return null;
    }
    return withConfig(args, (config) => {
        let required = config.replace(/^config\?:/, 'config:');
        for (const name of declared) {
            required = required.replace(
                new RegExp(`\\b${name}\\?:`),
                `${name}:`,
            );
        }
        return required;
    });
}
