import type { ModuleSchema } from '@modular/core';
import type { SlotStep } from '@shoreline/lang';
import { docHints } from './docHints';
import {
    hintedRef,
    schemaParamRef,
    signalRef,
    type ParamRef,
} from './paramRefs';
import type { ResolvedCall } from './resolvedCall';
import type { JSONSchema } from '../../shared/dsl/jsonSchema';
import { schemaSlot } from './schemaSlots';

/**
 * A call of the module `schema` describes. As a chain method its receiver is
 * the first positional argument.
 */
export function moduleCall(
    schema: ModuleSchema,
    chained: boolean,
): ResolvedCall {
    const positionals = schema.positionalArgs ?? [];
    const skipped = chained ? 1 : 0;
    const configSlot = positionals.length - skipped;
    const { $defs: defs, properties: props = {} } =
        schema.paramsSchema as JSONSchema;
    const refOf = (name: string) => schemaParamRef(schema, name);
    const positionalAt = (index: number): string | undefined =>
        positionals[index + skipped]?.name;

    /**
     * A slot inside param `name`. One reached through array elements alone
     * takes the param's own control; one inside a nested member takes a control
     * named after that member, from the `#[input]` metadata its schema carries
     * when it has some.
     */
    const paramSlot = (
        name: string,
        path: readonly SlotStep[],
    ): ParamRef | null => {
        const isSignal = schema.signalParams.some((p) => p.name === name);
        if (path.length === 0 && isSignal) {
            return refOf(name);
        }
        const found = schemaSlot(props[name], path, defs);
        if (!found) {
            return null;
        }
        const members = path.flatMap((s) => ('member' in s ? [s.member] : []));
        if (members.length === 0 && isSignal) {
            return refOf(name);
        }
        const label = members.at(-1) ?? name;
        if (members.length > 0 && found.meta) {
            return signalRef(found.meta, label);
        }
        const described =
            members.length > 0 ? found.description : props[name]?.description;
        return hintedRef(label, docHints(described ?? ''));
    };

    return {
        argParam(index) {
            const name = positionalAt(index);
            return name === undefined ? null : refOf(name);
        },
        options: (index) =>
            index === configSlot
                ? new Map(Object.keys(props).map((key) => [key, refOf(key)]))
                : null,
        positionalNames: (count) =>
            new Set(positionals.slice(0, count + skipped).map((p) => p.name)),
        slot(index, path) {
            const name = positionalAt(index);
            if (name !== undefined) {
                return paramSlot(name, path);
            }
            const [first, ...rest] = path;
            return index === configSlot && first && 'member' in first
                ? paramSlot(first.member, rest)
                : null;
        },
    };
}
