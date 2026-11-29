type JsonSchema = Record<string, unknown>;

/** Applies `map` to the value at each signal position, keyed by its path. */
export type SignalMapper = (
    value: unknown,
    path: string,
    map: (value: unknown, path: string) => unknown,
) => unknown;

const SIGNAL_DEFS = new Set(['PolySignal', 'LaneSum', 'Signal']);

/** Deeper than any param schema nests signals; also stops recursive defs. */
const MAX_DEPTH = 8;

function isTuple(schema: JsonSchema): boolean {
    return Array.isArray(schema.prefixItems);
}

/**
 * Build a mapper that rewrites the signal positions of a param whose schema
 * nests signals inside arrays, tuples and unions (`$mix.inputs`,
 * `$keyframes.keyframes`, …). Returns null when the schema holds no signal.
 */
export function buildSignalMapper(
    schema: JsonSchema,
    defs: Record<string, JsonSchema> | undefined,
): SignalMapper | null {
    const build = (node: JsonSchema, depth: number): SignalMapper | null => {
        if (depth > MAX_DEPTH) {
            return null;
        }
        if (typeof node.$ref === 'string') {
            const name = node.$ref.replace('#/$defs/', '');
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
        if (isTuple(node)) {
            const slots = node.prefixItems as JsonSchema[];
            const items = slots.map((item) => build(item, depth + 1));
            if (items.every((m) => m === null)) {
                return null;
            }
            return (value, path, map) =>
                Array.isArray(value)
                    ? value.map((v, i) =>
                          items[i]
                              ? items[i](v, `${path}.${i}`, map)
                              : slots[i]?.type === 'null'
                                ? // An undefined element would read as silence.
                                  null
                                : v,
                      )
                    : value;
        }
        if (node.type === 'array' && node.items && !Array.isArray(node.items)) {
            const item = build(node.items as JsonSchema, depth + 1);
            return item
                ? (value, path, map) =>
                      Array.isArray(value)
                          ? value.map((v, i) => item(v, `${path}.${i}`, map))
                          : value
                : null;
        }
        const union = (node.anyOf ?? node.oneOf) as JsonSchema[] | undefined;
        if (union) {
            const branches = union.map((branch) => ({
                mapper: build(branch, depth + 1),
                tuple: isTuple(branch) ? branch : null,
            }));
            const literals = union.flatMap((branch) =>
                literalsOf(branch, defs),
            );
            if (branches.every((b) => b.mapper === null)) {
                return null;
            }
            const wrapsBare = branches.some(
                (b) =>
                    (b.tuple?.prefixItems as unknown[] | undefined)?.length ===
                    1,
            );
            return (value, path, map) => {
                // A branch naming the value, like `'step'`, takes it as is.
                if (literals.includes(value)) {
                    return value;
                }
                // A tuple branch applies to an array of exactly its length
                // whose array-typed slots hold arrays; any other value is a
                // plain signal.
                const picked = branches.find(
                    (b) =>
                        b.mapper &&
                        (b.tuple
                            ? tupleFits(b.tuple, value)
                            : !branches.some(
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

/** The values an enum or const branch names. */
function literalsOf(
    branch: JsonSchema,
    defs: Record<string, JsonSchema> | undefined,
): unknown[] {
    const node =
        typeof branch.$ref === 'string'
            ? defs?.[branch.$ref.replace('#/$defs/', '')]
            : branch;
    if (!node) {
        return [];
    }
    if (Array.isArray(node.enum)) {
        return node.enum as unknown[];
    }
    return 'const' in node ? [node.const] : [];
}

function tupleFits(tuple: JsonSchema, value: unknown): boolean {
    const slots = tuple.prefixItems as JsonSchema[];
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
