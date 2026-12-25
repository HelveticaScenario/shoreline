import { isPlainObject } from './plainObject';
import {
    paramTypeClass,
    type OutputClass,
} from '../../shared/dsl/outputResolutionRule';
import {
    branches,
    refName,
    SIGNAL_DEFS,
    type JSONSchema,
} from '../../shared/dsl/jsonSchema';

/**
 * Applies `map` to the value at each signal position, keyed by its path, with
 * the class of input that position is: its own `#[input]` type when it
 * declares one, else `cv`.
 */
export type SignalMapper = (
    value: unknown,
    path: string,
    map: (value: unknown, path: string, inputClass: OutputClass) => unknown,
) => unknown;

/** Deeper than any param schema nests signals; also stops recursive defs. */
const MAX_DEPTH = 8;

/**
 * Build a mapper that rewrites the signal positions of a param whose schema
 * nests signals inside arrays, tuples, unions and objects (`$mix.inputs`,
 * `$keyframes.keyframes`, `$eq.sections`, …). Returns null when the schema
 * holds no signal.
 */
export function buildSignalMapper(
    schema: JSONSchema,
    defs: JSONSchema['$defs'],
): SignalMapper | null {
    const build = (
        node: JSONSchema,
        depth: number,
        outer: OutputClass,
    ): SignalMapper | null => {
        if (depth > MAX_DEPTH) {
            return null;
        }
        const inputClass = signalClass(node['x-signal']) ?? outer;
        const name = refName(node);
        if (name !== null) {
            if (SIGNAL_DEFS.has(name)) {
                return (value, path, map) => map(value, path, inputClass);
            }
            // The factory prepares a scale input itself.
            if (name === 'ScaleSignal') {
                return null;
            }
            const def = defs?.[name];
            return def ? build(def, depth + 1, inputClass) : null;
        }
        const slots = node.prefixItems;
        if (slots) {
            const items = slots.map((item) =>
                build(item, depth + 1, inputClass),
            );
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
            const item = build(node.items, depth + 1, inputClass);
            return item
                ? (value, path, map) =>
                      Array.isArray(value)
                          ? value.map((v, i) => item(v, `${path}.${i}`, map))
                          : value
                : null;
        }
        if (node.properties) {
            const members = Object.entries(node.properties).flatMap(
                ([key, member]) => {
                    const mapper = member
                        ? build(member, depth + 1, inputClass)
                        : null;
                    return mapper ? [{ key, mapper }] : [];
                },
            );
            if (members.length === 0) {
                return null;
            }
            return (value, path, map) => {
                if (!isPlainObject(value)) {
                    return value;
                }
                const mapped: Record<string, unknown> = { ...value };
                for (const { key, mapper } of members) {
                    if (mapped[key] !== undefined) {
                        mapped[key] = mapper(
                            mapped[key],
                            `${path}.${key}`,
                            map,
                        );
                    }
                }
                return mapped;
            };
        }
        const options = branches(node).map((branch) => ({
            mapper: build(branch, depth + 1, inputClass),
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
    return build(schema, 0, 'cv');
}

/** The input class of a signal whose schema carries `x-signal` metadata. */
function signalClass(meta: unknown): OutputClass | null {
    return typeof meta === 'object' && meta !== null && 'paramType' in meta
        ? paramTypeClass(String(meta.paramType))
        : null;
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
