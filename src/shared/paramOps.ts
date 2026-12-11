/*
 * Edits to one module's params that the engine applies without a patch update
 * (`setModuleParam`). An edit can never add or retarget a cable, but removing
 * a list item or object key can drop one (removing an EQ band drops the cables
 * it holds). Params the edit does not touch keep the values the engine's patch
 * has.
 */

/** A path through a module's params: object keys and list indices. */
export type ParamPath = readonly (string | number)[];

export type ParamOp =
    /** Put `value` at `path`: an object key, or an existing list item. */
    | { op: 'set'; path: ParamPath; value: unknown }
    /** Put `value` into a list before the item at `path`'s last index. */
    | { op: 'insert'; path: ParamPath; value: unknown }
    /** Remove the list item or object key at `path`. */
    | { op: 'remove'; path: ParamPath };

/** The edit that sets a control module's `value` param. */
export const setValue = (value: number): ParamOp[] => [
    { op: 'set', path: ['value'], value },
];

/** The new `value` a control's edit sets, if it sets one. */
export function editedValue(ops: readonly ParamOp[]): number | undefined {
    const op = ops.findLast(
        (o) => o.op === 'set' && o.path.length === 1 && o.path[0] === 'value',
    );
    return op?.op === 'set' && typeof op.value === 'number'
        ? op.value
        : undefined;
}

type Json = unknown;

const isObject = (v: Json): v is Record<string, Json> =>
    typeof v === 'object' && v !== null && !Array.isArray(v);

/** A cable or a buffer: an object that names a module. */
const isReference = (v: Json): boolean =>
    isObject(v) && typeof v.module === 'string';

function hasReference(v: Json): boolean {
    if (Array.isArray(v)) return v.some(hasReference);
    if (!isObject(v)) return false;
    return isReference(v) || Object.values(v).some(hasReference);
}

function equal(a: Json, b: Json): boolean {
    if (a === b) return true;
    if (Array.isArray(a) && Array.isArray(b)) {
        return a.length === b.length && a.every((x, i) => equal(x, b[i]));
    }
    if (isObject(a) && isObject(b)) {
        const keys = Object.keys(a);
        return (
            keys.length === Object.keys(b).length &&
            keys.every((k) => k in b && equal(a[k], b[k]))
        );
    }
    return false;
}

/** The first index where two lists differ, at most the shorter's length. */
function firstDifference(a: readonly Json[], b: readonly Json[]): number {
    const end = Math.min(a.length, b.length);
    let i = 0;
    while (i < end && equal(a[i], b[i])) i++;
    return i;
}

function listOps(
    before: readonly Json[],
    after: readonly Json[],
    path: ParamPath,
): ParamOp[] {
    if (before.length === after.length) {
        return after.flatMap((item, j) =>
            paramOps(before[j], item, [...path, j]),
        );
    }
    const i = firstDifference(before, after);
    if (
        after.length === before.length + 1 &&
        equal(before.slice(i), after.slice(i + 1)) &&
        !hasReference(after[i])
    ) {
        return [{ op: 'insert', path: [...path, i], value: after[i] }];
    }
    if (
        after.length === before.length - 1 &&
        equal(before.slice(i + 1), after.slice(i))
    ) {
        return [{ op: 'remove', path: [...path, i] }];
    }
    const whole = replaced(after, path);
    if (whole.length > 0) return whole;
    // The list holds cables, so it cannot be set whole. Edit the items both
    // lists share in place, then insert new items until one holds a cable, or
    // remove surplus items from the end. A switch between a flat list and a
    // list of lists (EQ lanes split or merged) sends nothing; only a patch
    // update can apply it.
    const shared = Math.min(before.length, after.length);
    if (shared > 0 && Array.isArray(before[0]) !== Array.isArray(after[0])) {
        return [];
    }
    const ops = after
        .slice(0, shared)
        .flatMap((item, j) => paramOps(before[j], item, [...path, j]));
    for (let j = shared; j < after.length && !hasReference(after[j]); j++) {
        ops.push({ op: 'insert', path: [...path, j], value: after[j] });
    }
    for (let j = before.length - 1; j >= shared; j--) {
        ops.push({ op: 'remove', path: [...path, j] });
    }
    return ops;
}

function replaced(after: Json, path: ParamPath): ParamOp[] {
    // A value holding a cable is left out; only a patch update can connect one.
    if (path.length === 0 || hasReference(after)) return [];
    return [{ op: 'set', path, value: after }];
}

/**
 * The edit that turns params `before` into `after`: a `set` of each changed
 * value or added key, an `insert` or `remove` of each list item gained or
 * lost, and a `remove` of each dropped key. Changes that would add or
 * retarget a cable are left out, so `applyParamOps(before, ops)` can differ
 * from `after`.
 */
export function paramOps(
    before: Json,
    after: Json,
    path: ParamPath = [],
): ParamOp[] {
    if (equal(before, after)) return [];
    if (Array.isArray(before) && Array.isArray(after)) {
        return listOps(before, after, path);
    }
    if (
        isObject(before) &&
        isObject(after) &&
        !isReference(before) &&
        !isReference(after)
    ) {
        const removed: ParamOp[] = Object.keys(before)
            .filter((k) => !(k in after))
            .map((k) => ({ op: 'remove', path: [...path, k] }));
        return [
            ...Object.entries(after).flatMap(([k, v]) =>
                paramOps(before[k], v, [...path, k]),
            ),
            ...removed,
        ];
    }
    return replaced(after, path);
}

/** `params` with `ops` applied, skipping each op whose path is not in them. */
export function applyParamOps(params: Json, ops: readonly ParamOp[]): Json {
    const root = structuredClone(params);
    for (const op of ops) {
        const parent = op.path
            .slice(0, -1)
            .reduce(
                (value, key) =>
                    value == null
                        ? undefined
                        : (value as Record<string | number, Json>)[key],
                root,
            );
        const key = op.path.at(-1);
        if (Array.isArray(parent) && typeof key === 'number') {
            if (op.op === 'set' && key < parent.length) {
                parent[key] = structuredClone(op.value);
            }
            if (op.op === 'insert' && key <= parent.length) {
                parent.splice(key, 0, structuredClone(op.value));
            }
            if (op.op === 'remove' && key < parent.length)
                parent.splice(key, 1);
        } else if (isObject(parent) && typeof key === 'string') {
            if (op.op === 'set') parent[key] = structuredClone(op.value);
            if (op.op === 'remove') delete parent[key];
        }
    }
    return root;
}
