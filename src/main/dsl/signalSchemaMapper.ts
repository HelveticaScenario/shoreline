import {
    branches,
    refName,
    SIGNAL_DEFS,
    type JSONSchema,
} from '../../shared/dsl/jsonSchema';

/** Applies `map` to the value at each signal position, keyed by its path. */
export type SignalMapper = (
    value: unknown,
    path: string,
    map: (value: unknown, path: string) => unknown,
) => unknown;

/** Deeper than any param schema nests signals; also stops recursive defs. */
const MAX_DEPTH = 8;

/**
 * Build a mapper that rewrites the signal positions of a param whose schema
 * nests signals inside arrays, tuples and unions (`$mix.inputs`,
 * `$keyframes.keyframes`, …). Returns null when the schema holds no signal.
 */
export function buildSignalMapper(
    schema: JSONSchema,
    defs: JSONSchema['$defs'],
): SignalMapper | null {
    const build = (node: JSONSchema, depth: number): SignalMapper | null => {
        if (depth > MAX_DEPTH) {
            return null;
        }
        const name = refName(node);
        if (name !== null) {
            if (SIGNAL_DEFS.has(name)) {
                return (value, path, map) => map(value, path);
            }
            // The factory prepares a scale input itself.
            if (name === 'ScaleSignal') {
                return null;
            }
            const def = defs?.[name];
            return def ? build(def, depth + 1) : null;
        }
        const slots = node.prefixItems;
        if (slots) {
            const items = slots.map((item) => build(item, depth + 1));
            if (items.every((m) => m === null)) {
                return null;
            }
            return (value, path, map) =>
                Array.isArray(value)
                    ? value.map((v, i) =>
                          items[i]
                              ? items[i](v, `${path}.${i}`, map)
                              : slots.at(i)?.type === 'null'
                                ? // An undefined element would read as silence.
                                  null
                                : v,
                      )
                    : value;
        }
        if (node.items) {
            const item = build(node.items, depth + 1);
            return item
                ? (value, path, map) =>
                      Array.isArray(value)
                          ? value.map((v, i) => item(v, `${path}.${i}`, map))
                          : value
                : null;
        }
        const options = branches(node).map((branch) => ({
            mapper: build(branch, depth + 1),
            tuple: branch.prefixItems,
        }));
        if (options.some((o) => o.mapper !== null)) {
            const wrapsBare = options.some((o) => o.tuple?.length === 1);
            return (value, path, map) => {
                // A tuple branch applies to an array of exactly its length
                // whose array-typed slots hold arrays; any other value is a
                // plain signal.
                const picked = options.find(
                    (b) =>
                        b.mapper &&
                        (b.tuple
                            ? tupleFits(b.tuple, value)
                            : !options.some(
                                  (o) => o.tuple && tupleFits(o.tuple, value),
                              )),
                );
                if (!picked?.mapper) {
                    return value;
                }
                // Beside a one-element tuple, a bare value is that tuple's
                // element. Wrapping it keeps a many-lane signal, which maps to
                // an array, from reading as a tuple.
                return wrapsBare && !picked.tuple && !Array.isArray(value)
                    ? [picked.mapper(value, `${path}.0`, map)]
                    : picked.mapper(value, path, map);
            };
        }
        return null;
    };
    return build(schema, 0);
}

function tupleFits(slots: readonly JSONSchema[], value: unknown): boolean {
    return (
        Array.isArray(value) &&
        value.length === slots.length &&
        slots.every((slot, i) => {
            const v: unknown = value[i];
            switch (slot.type) {
                case 'array':
                    return Array.isArray(v);
                case 'null':
                    return v == null;
                case 'number':
                    return v != null;
                default:
                    return true;
            }
        })
    );
}
