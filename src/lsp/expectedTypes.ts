import {
    type AnalyzedBinding,
    type ExpectedTypes,
    type InlineBindingExpression,
    type ValidationResult,
} from '@shoreline/lang';

/**
 * The expected type of each `:=` with no written type, by a key that stays
 * the same across edits that keep its name and the names before it.
 */
export type KeyedTypes = ReadonlyMap<string, string>;

export const NO_KEYED_TYPES: KeyedTypes = new Map();

/** The `:=` names with no written type, each by its key. */
export function untypedBindings(
    validation: ValidationResult,
): Map<string, AnalyzedBinding> {
    const seen = new Map<string, number>();
    const keyed = new Map<string, AnalyzedBinding>();
    for (const binding of validation.bindings) {
        if (binding.typeSpan) {
            continue;
        }
        const nth = seen.get(binding.name) ?? 0;
        seen.set(binding.name, nth + 1);
        keyed.set(`${binding.name}#${nth}`, binding);
    }
    return keyed;
}

/** `types` given to the `:=` names of `validation` that have their keys. */
export function expectedTypesOf(
    validation: ValidationResult,
    types: KeyedTypes,
): ExpectedTypes {
    const byNode = new Map<InlineBindingExpression, string>();
    for (const [key, { node }] of untypedBindings(validation)) {
        const type = types.get(key);
        if (type !== undefined) {
            byNode.set(node, type);
        }
    }
    return byNode;
}

export function sameKeyedTypes(a: KeyedTypes, b: KeyedTypes): boolean {
    return (
        a.size === b.size && [...a].every(([key, type]) => b.get(key) === type)
    );
}

/** The types of `read` that a read has checked. */
export function keptTypes({
    types,
    unchecked,
}: {
    types: KeyedTypes;
    unchecked: ReadonlySet<string>;
}): KeyedTypes {
    return new Map([...types].filter(([key]) => !unchecked.has(key)));
}

/**
 * The expected types of `from`'s `:=` names given to those of `to`, which
 * renames a name of it: in order where it has as many, as a rename keeps them,
 * or else by key. Each type is written as `rewrite` gives it.
 */
export function renamedTypes(
    from: { validation: ValidationResult; expected: KeyedTypes },
    to: ValidationResult,
    rewrite: (type: string) => string,
): ExpectedTypes {
    const before = [...untypedBindings(from.validation).keys()];
    const after = [...untypedBindings(to)];
    const byNode = new Map<InlineBindingExpression, string>();
    after.forEach(([key, { node }], i) => {
        const type = from.expected.get(
            before.length === after.length ? before[i] : key,
        );
        if (type !== undefined) {
            byNode.set(node, rewrite(type));
        }
    });
    return byNode;
}
