/**
 * Shared JSON Schema → TypeScript type expression resolver.
 *
 * Used by both the main-process type generation (typescriptLibGen)
 * and the renderer Docs panel to display human-readable param types.
 */

import type schemas from '@modular/core/schemas.json';
import { propertyKey } from '@shoreline/lang';
import { refName, type JSONSchema } from './jsonSchema';
import { ASSET_PARAM_KINDS } from './assetParamTypes';

/**
 * A single module schema entry, typed from the actual schemas.json data.
 * Replaces the looser hand-written `ModuleSchema` interface from N-API.
 */
export type Schema = (typeof schemas)[number];

/** The full schemas array type inferred from schemas.json. */
export type Schemas = typeof schemas;

/** The DSL type of each `$def` that has one of its own; a file is its path. */
const DEF_TYPES: ReadonlyMap<string, string> = new Map([
    ...Object.keys(ASSET_PARAM_KINDS).map((def) => [def, 'string'] as const),
    ['Buffer', 'BufferOutputRef'],
    ['EnoscScale', 'EnoscScale'],
    ['KeyframeCurve', 'KeyframeCurve'],
    ['KeyframeSchema', 'Keyframe'],
    ['LaneSum', 'LaneSum<Signal>'],
    ['PhaseWarp', 'PhaseWarp'],
    ['PolySignal', 'Poly<Signal>'],
    // The wire payload of a pattern, which recurses.
    ['SeqPatternSource', 'Pattern'],
    ['Signal', 'Signal'],
]);

/** The `$def` of `rootSchema` that `ref` leads to. */
function resolveRef(ref: string, rootSchema: JSONSchema): JSONSchema {
    const resolved = rootSchema.$defs?.[refName({ $ref: ref }) ?? ''];
    if (!resolved) {
        throw new Error(`Unresolved $ref: ${ref}`);
    }
    return resolved;
}

/**
 * Information about a single variant in an enum-style JSON Schema.
 */
export interface EnumVariantInfo {
    /** The JSON-serialized const value (e.g., `"throughZero"`) */
    value: string;
    /** The raw const value */
    rawValue: unknown;
    /** Description from the Rust `///` doc comment on the variant, if any */
    description?: string;
}

/**
 * Extract enum variant information (including descriptions) from a JSON Schema node.
 *
 * Returns an array of `EnumVariantInfo` if the schema represents an enum,
 * or `null` if it does not. Follows `$ref` pointers, but for a `$def` with a
 * DSL type of its own.
 */
export function getEnumVariants(
    schema: JSONSchema,
    rootSchema: JSONSchema,
): EnumVariantInfo[] | null {
    if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
        return null;
    }

    // Follow $ref
    if (schema.$ref) {
        return DEF_TYPES.has(refName(schema) ?? '')
            ? null
            : getEnumVariants(resolveRef(schema.$ref, rootSchema), rootSchema);
    }

    // OneOf / anyOf with all-const variants (schemars output for documented enums)
    const variants = schema.oneOf || schema.anyOf;
    if (variants !== undefined) {
        const isEnum = variants.every((v: JSONSchema) => v.const !== undefined);
        if (isEnum) {
            return variants.map((v) => ({
                description: v.description,
                rawValue: v.const,
                value: JSON.stringify(v.const),
            }));
        }
        return null;
    }

    // Bare enum array (schemars output for undocumented enums)
    if (schema.enum !== undefined && schema.enum.length > 0) {
        return schema.enum.map((v) => ({
            description: undefined,
            rawValue: v,
            value: JSON.stringify(v),
        }));
    }

    return null;
}

/**
 * Convert a JSON Schema node into a human-readable TypeScript type expression.
 *
 * Handles: `$ref` (Signal/PolySignal/LaneSum + arbitrary defs), `oneOf`/`anyOf`
 * enum patterns, `allOf`, nullable type arrays, primitive types, object types,
 * array/tuple types, and `enum` schemas.
 */
export function schemaToTypeExpr(
    schema: JSONSchema,
    rootSchema: JSONSchema,
): string {
    // Handle oneOf/anyOf - check if all variants resolve to Signal
    if (schema.oneOf || schema.anyOf) {
        const variants = schema.oneOf || schema.anyOf;
        if (variants !== undefined) {
            // Filter out null variants (from Rust Option<T>); optionality is
            // Handled at the param level with `?:` in TypeScript.
            const nonNullVariants = variants.filter(
                (v: JSONSchema) =>
                    !(v && typeof v === 'object' && v.type === 'null'),
            );

            // If all non-null variants were filtered out, treat as unknown
            if (nonNullVariants.length === 0) {
                return 'unknown';
            }

            // If only one non-null variant remains, resolve it directly
            if (nonNullVariants.length === 1) {
                return schemaToTypeExpr(nonNullVariants[0], rootSchema);
            }

            // Check if this is an enum (all variants have 'const')
            const isEnum = nonNullVariants.every(
                (v: JSONSchema) => v.const !== undefined,
            );
            if (isEnum) {
                return nonNullVariants
                    .map((v: JSONSchema) => JSON.stringify(v.const))
                    .join(' | ');
            }

            const types = nonNullVariants.map((v: JSONSchema) =>
                schemaToTypeExpr(v, rootSchema),
            );
            // If all variants are Signal, return Signal
            if (types.every((t) => t === 'Signal')) {
                return 'Poly<Signal>';
            }
            // If it's a mix but includes Signal[], treat as Signal (for Poly<Signal>)
            if (types.includes('Signal') && types.includes('Signal[]')) {
                return 'Poly<Signal>';
            }

            // Otherwise, return the union of all variant types
            return types.join(' | ');
        }
    }
    if (schema.allOf) {
        return 'any';
    }
    if (schema.type !== undefined && typeof schema.type !== 'string') {
        // Handle union type arrays like ["integer", "null"] or ["string", "null"]
        const nonNullTypes = schema.type.filter((t) => t !== 'null');
        if (nonNullTypes.length === 1) {
            // This is a nullable type, treat it as the non-null type (optional in TS)
            const singleType = nonNullTypes[0];
            if (singleType === 'integer' || singleType === 'number') {
                return 'number';
            }
            if (singleType === 'string') {
                return 'string';
            }
            if (singleType === 'boolean') {
                return 'boolean';
            }
        }
        // Fall back to union of all non-null types
        const mapped = nonNullTypes.map((t) => {
            if (t === 'integer' || t === 'number') {
                return 'number';
            }
            if (t === 'string') {
                return 'string';
            }
            if (t === 'boolean') {
                return 'boolean';
            }
            return 'any';
        });
        return mapped.length > 0 ? mapped.join(' | ') : 'any';
    }

    if (schema.$ref) {
        return (
            DEF_TYPES.get(refName(schema) ?? '') ??
            schemaToTypeExpr(resolveRef(schema.$ref, rootSchema), rootSchema)
        );
    }

    if (schema.enum) {
        if (schema.enum.length === 0) {
            throw new Error('Unsupported enum schema');
        }
        return schema.enum.map((v) => JSON.stringify(v)).join(' | ');
    }

    const { type } = schema;

    if (type === 'integer' || type === 'number') {
        return 'number';
    }
    if (type === 'string') {
        return 'string';
    }
    if (type === 'boolean') {
        return 'boolean';
    }

    const looksLikeObject =
        type === 'object' ||
        (Boolean(schema.properties) && typeof schema.properties === 'object');
    if (looksLikeObject) {
        const props = schema.properties;
        if (!props || typeof props !== 'object') {
            return '{}';
        }

        const requiredSet = new Set<string>(schema.required);
        const entries = Object.entries(props);
        if (entries.length === 0) {
            return '{}';
        }

        const parts: string[] = [];
        for (const [propName, propSchema] of entries) {
            if (!propSchema) {
                continue;
            }
            const optional = requiredSet.has(propName) ? '' : '?';
            parts.push(
                `${propertyKey(propName, '"')}${optional}: ${schemaToTypeExpr(propSchema, rootSchema)}`,
            );
        }
        return `{ ${parts.join('; ')} }`;
    }

    if (type === 'array') {
        if (schema.prefixItems !== undefined) {
            const tuple = schema.prefixItems
                .map((s) => schemaToTypeExpr(s, rootSchema))
                .join(', ');
            return `[${tuple}]`;
        }
        if (schema.items) {
            const item = schemaToTypeExpr(schema.items, rootSchema);
            return item.includes(' | ') ? `(${item})[]` : `${item}[]`;
        }
        throw new Error('Unsupported array schema: missing items/prefixItems');
    }

    if (type === undefined) {
        // Schema with only 'const' (used in tagged unions)
        if (schema.const !== undefined) {
            return JSON.stringify(schema.const);
        }
        console.error(
            'Schema with missing type:',
            JSON.stringify(schema, null, 2),
        );
        throw new Error('Unsupported schema: missing type');
    }

    // A tuple slot that holds no value, like a keyframe's `[value, null, curve]`.
    if (type === 'null') {
        return 'null | undefined';
    }

    throw new Error(`Unsupported scalar type: ${type}`);
}
