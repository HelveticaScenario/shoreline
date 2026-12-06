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

/**
 * The expected types of `from`'s `:=` names given to those of `to`, an edited
 * copy of it: in order where it has as many, which a rename keeps, or else
 * by key.
 */
export function carriedTypes(
    from: { validation: ValidationResult; expected: KeyedTypes },
    to: ValidationResult,
): ExpectedTypes {
    const before = [...untypedBindings(from.validation).keys()];
    const after = [...untypedBindings(to)];
    if (before.length !== after.length) {
        return expectedTypesOf(to, from.expected);
    }
    const byNode = new Map<InlineBindingExpression, string>();
    after.forEach(([, { node }], i) => {
        const type = from.expected.get(before[i]);
        if (type !== undefined) {
            byNode.set(node, type);
        }
    });
    return byNode;
}
