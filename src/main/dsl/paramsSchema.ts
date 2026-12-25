import type { ModuleSchema } from '@modular/core';
import {
    branches,
    refName,
    SIGNAL_DEFS,
    type JSONSchema,
} from '../../shared/dsl/jsonSchema';

export interface ParamDescriptor {
    name: string;
    /** The `$def` the param takes a value of, if any: `PolySignal`, `Wav`. */
    def: string | null;
    /** Whether it takes null in place of a value of `def`. */
    nullable: boolean;
    /** What an input reads: `audio`, `gate`. */
    paramType?: string;
}

export type ProcessedModuleSchema = ModuleSchema & {
    params: ParamDescriptor[];
    paramsByName: Record<string, ParamDescriptor>;
};

export function processModuleSchema(
    schema: ModuleSchema,
): ProcessedModuleSchema {
    const { properties = {} } = schema.paramsSchema as {
        properties?: Record<string, JSONSchema>;
    };
    const params = Object.entries(properties).map(
        ([name, property]): ParamDescriptor => {
            const own = refName(property);
            return {
                def:
                    own ??
                    branches(property)
                        .map(refName)
                        .find((ref) => ref !== null) ??
                    null,
                name,
                nullable: own === null,
                paramType: schema.signalParams?.find((p) => p.name === name)
                    ?.paramType,
            };
        },
    );
    return {
        ...schema,
        params,
        paramsByName: Object.fromEntries(params.map((p) => [p.name, p])),
    };
}

export function processSchemas(
    schemas: ModuleSchema[],
): ProcessedModuleSchema[] {
    return schemas.map(processModuleSchema);
}

/**
 * Whether a module is a chain method of collections.
 *
 * A module qualifies when its name starts with `$`, its first positional
 * argument is a signal it needs — so the receiver can be that argument —
 * and it has an output. The runtime (chainModules) and type
 * generation (typescriptLibGen) share this predicate.
 */
export function qualifiesForChain(s: ProcessedModuleSchema): boolean {
    // `$buffer` returns a buffer reference rather than a signal output.
    if (!s.name.startsWith('$') || s.name === '$buffer') {
        return false;
    }
    if (!s.outputs || s.outputs.length === 0) {
        return false;
    }
    const first = s.positionalArgs?.[0];
    if (!first) {
        return false;
    }
    const param = s.paramsByName[first.name];
    if (!param?.def || param.nullable || !SIGNAL_DEFS.has(param.def)) {
        return false;
    }
    // Every segment is a property name at run time and a member of a
    // generated interface.
    return s.name
        .slice(1)
        .split('.')
        .every((segment) => /^[A-Za-z_][$A-Za-z0-9_]*$/.test(segment));
}

/**
 * The chain method of a module: the last dotted segment of its name, without
 * the leading `$` (`$lpf` → `lpf`, `$mi.chorus` → `chorus`).
 */
export function chainMethodName(name: string): string {
    const base = name.split('.').pop() ?? name;
    return base.startsWith('$') ? base.slice(1) : base;
}
