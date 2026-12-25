/**
 * Slots inside a module param's value — an element of a poly array, a
 * tuple position, a member of a nested object (`$eq`'s `sections`) — read
 * from the param's JSON schema.
 */
import type { SlotStep } from '@shoreline/lang';
import {
    branches,
    refName,
    SIGNAL_DEFS,
    type JSONSchema,
} from '../../shared/dsl/jsonSchema';

const MAX_DEPTH = 32;

type Defs = JSONSchema['$defs'];

/** The `#[input]` metadata a nested signal member carries as `x-signal`. */
export interface SignalMeta {
    paramType: string;
    defaultValue?: number;
    minValue?: number;
    maxValue?: number;
    controlMin?: number;
    controlMax?: number;
}

/** A slot at a path inside a param, with the deepest member on the path
 *  that carries `#[input]` metadata, or else the description of the deepest
 *  one that has a description (null when none does). */
export interface SchemaSlot {
    description: string | null;
    meta: SignalMeta | null;
}

/**
 * The slot at `path` inside a value of `schema`, or null when it holds no
 * signal. `defs` resolves `$ref`s.
 */
export function schemaSlot(
    schema: JSONSchema | undefined,
    path: readonly SlotStep[],
    defs: Defs,
    depth = 0,
): SchemaSlot | null {
    if (!schema || depth > MAX_DEPTH) {
        return null;
    }
    if (path.length === 0) {
        return holdsSignal(schema, defs, depth)
            ? { description: null, meta: null }
            : null;
    }
    const [step, ...rest] = path;
    for (const child of children(schema, step, defs, depth)) {
        const found = schemaSlot(child, rest, defs, depth + 1);
        if (found) {
            if (found.meta || !('member' in step)) {
                return found;
            }
            const meta = signalMeta(child['x-signal']);
            if (meta) {
                return { description: null, meta };
            }
            return {
                description: found.description ?? child.description ?? null,
                meta: null,
            };
        }
    }
    return null;
}

function signalMeta(v: unknown): SignalMeta | null {
    return typeof v === 'object' && v !== null && 'paramType' in v
        ? (v as SignalMeta)
        : null;
}

function holdsSignal(s: JSONSchema, defs: Defs, depth: number): boolean {
    if (depth > MAX_DEPTH) {
        return false;
    }
    const ref = refName(s);
    if (ref !== null) {
        return SIGNAL_DEFS.has(ref) || holdsSignal(def(defs, ref), defs, depth);
    }
    return branches(s).some((b) => holdsSignal(b, defs, depth + 1));
}

/** The schemas `step` reaches inside a value of `s`. */
function children(
    s: JSONSchema,
    step: SlotStep,
    defs: Defs,
    depth: number,
): readonly JSONSchema[] {
    if (depth > MAX_DEPTH) {
        return [];
    }
    const ref = refName(s);
    if (ref !== null) {
        if (SIGNAL_DEFS.has(ref)) {
            return ref !== 'Signal' && 'element' in step
                ? [{ $ref: '#/$defs/Signal' }]
                : [];
        }
        return children(def(defs, ref), step, defs, depth + 1);
    }
    const out = branches(s).flatMap((b) => children(b, step, defs, depth + 1));
    if ('element' in step) {
        const item = s.prefixItems ? s.prefixItems[step.element] : s.items;
        return item ? [...out, item] : out;
    }
    const member = s.properties?.[step.member];
    return member ? [...out, member] : out;
}

const def = (defs: Defs, name: string): JSONSchema => defs?.[name] ?? {};
