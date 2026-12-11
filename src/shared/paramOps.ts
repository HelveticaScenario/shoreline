/**
 * Edits to one module's params that the engine applies without a patch
 * update (`setModuleParam`). A path steps through object keys and list
 * indices. An edit never carries a module reference, so a cable changes only
 * with a patch update, and everything an edit does not name stays as the
 * patch the engine applies it to has it.
 */
export type ParamPath = readonly (string | number)[];

export type ParamOp =
    /** Put `value` at `path`: an object key, or an existing list item. */
    | { op: 'set'; path: ParamPath; value: unknown }
    /** Put `value` into a list before the item at `path`'s last index. */
    | { op: 'insert'; path: ParamPath; value: unknown }
    /** Take the list item or object key at `path` out. */
    | { op: 'remove'; path: ParamPath };

/** A control's edit: its `value` param. */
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
        return after.flatMap((item, i) =>
            paramOps(before[i], item, [...path, i]),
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
    return replaced(after, path);
}

function replaced(after: Json, path: ParamPath): ParamOp[] {
    // A change that would carry a cable waits for a patch update.
    if (path.length === 0 || hasReference(after)) return [];
    return [{ op: 'set', path, value: after }];
}

/**
 * The edit that turns params `before` into `after`: a `set` of each value
 * that changed, and an `insert` or `remove` where a list grew or shrank by
 * one item. Module references never change, so a change that would carry
 * one is left out.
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
    if (isObject(before) && isObject(after) && !isReference(before)) {
        const removed: ParamOp[] = Object.keys(before)
            .filter((k) => !(k in after))
            .map((k) => ({ op: 'remove', path: [...path, k] }));
        return [
            ...Object.entries(after).flatMap(([k, v]) =>
                k in before
                    ? paramOps(before[k], v, [...path, k])
                    : replaced(v, [...path, k]),
            ),
            ...removed,
        ];
    }
    return replaced(after, path);
}
