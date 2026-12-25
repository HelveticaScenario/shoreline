import type { ModuleSchema } from '@modular/core';
import {
    createFacetParamResolver,
    type FacetParamResolver,
} from '@shoreline/lang';

/** A getter for the facet param resolver that rebuilds it only when the schema list changes. */
export function cachedFacetParamResolver(
    getSchemas: (() => readonly ModuleSchema[] | undefined) | undefined,
): () => FacetParamResolver | undefined {
    let cachedSchemas: readonly ModuleSchema[] | undefined;
    let cached: FacetParamResolver | undefined;
    return () => {
        const schemas = getSchemas?.();
        if (!schemas || schemas.length === 0) {
            return undefined;
        }
        if (schemas !== cachedSchemas) {
            cachedSchemas = schemas;
            cached = createFacetParamResolver(schemas);
        }
        return cached;
    };
}
