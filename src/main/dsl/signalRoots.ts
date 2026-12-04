/**
 * Which bus or group a signal is rooted at: what `$bus()` or `$group()`
 * returns, and every signal built from one. A call's result is rooted where
 * its inputs are, the signal it is chained on and every argument alike,
 * inside lists and option objects too (`$saw('c', { fm: $bus() })`), and so
 * is each output of a module with several. A track labelling such a signal
 * is that bus's or group's track, the one sends or label suffixes reach by
 * its name. A track's name reads the track's output and roots nothing.
 */
import { outputSetOf } from './outputResolution';
import { isPlainObject } from './plainObject';

export type SignalRootKind = 'bus' | 'group';

const ROOTS = new WeakMap<object, object>();
const KINDS = new WeakMap<object, SignalRootKind>();

/** Root `signal` at `root`, the bus or group whose own signal it is. */
export function setSignalRoot(
    signal: object,
    root: object,
    kind: SignalRootKind,
): void {
    ROOTS.set(signal, root);
    KINDS.set(root, kind);
}

export function signalRootOf(signal: unknown): object | undefined {
    return typeof signal === 'object' && signal !== null
        ? ROOTS.get(signal)
        : undefined;
}

/** Root `result` where `source` is rooted, if anywhere. */
export function carrySignalRoot(result: unknown, source: unknown): void {
    const root = signalRootOf(source);
    if (root && typeof result === 'object' && result !== null) {
        ROOTS.set(result, root);
    }
}

/** The roots `value` holds: its own, or those of a list's items or an option object's values. */
function collectRoots(
    value: unknown,
    roots: Set<object>,
    seen: Set<object>,
): void {
    if (typeof value !== 'object' || value === null || seen.has(value)) {
        return;
    }
    seen.add(value);
    const root = ROOTS.get(value);
    if (root) {
        roots.add(root);
    } else if (Array.isArray(value)) {
        for (const item of value) {
            collectRoots(item, roots, seen);
        }
    } else if (isPlainObject(value)) {
        for (const item of Object.values(value)) {
            collectRoots(item, roots, seen);
        }
    }
}

function rootsMessage(name: string, roots: readonly object[]): string {
    const kinds = roots.map((root) => KINDS.get(root));
    const what =
        kinds[0] !== kinds[1]
            ? 'a bus and a group'
            : kinds[0] === 'bus'
              ? 'two buses'
              : 'two groups';
    return (
        `${name} takes signals from ${what}, and a signal belongs to one bus ` +
        'or group at most. Read a group by its track name instead.'
    );
}

/** The one bus or group `inputs` are rooted at, if any; two throw, naming `name`. */
export function rootOfInputs(
    name: string,
    inputs: readonly unknown[],
): object | undefined {
    const roots = new Set<object>();
    collectRoots(inputs, roots, new Set());
    if (roots.size > 1) {
        throw new Error(rootsMessage(name, [...roots]));
    }
    return roots.values().next().value;
}

/** Root `result`, and each output of a module with several, at `root`. */
export function rootResult(result: unknown, root: object | undefined): void {
    if (!root || typeof result !== 'object' || result === null) {
        return;
    }
    ROOTS.set(result, root);
    for (const output of Object.values(outputSetOf(result)?.values ?? {})) {
        if (typeof output === 'object' && output !== null) {
            ROOTS.set(output, root);
        }
    }
}

/** Root `result` where `inputs` are rooted, naming `name` if they disagree. */
export function rootFromInputs(
    name: string,
    result: unknown,
    inputs: readonly unknown[],
): void {
    rootResult(result, rootOfInputs(name, inputs));
}

/**
 * `fn`, rooting each result where its arguments are. A conflict throws
 * before `fn` runs, so it names `name` rather than a module built inside.
 */
export function rootingCall<F extends (...args: never[]) => unknown>(
    name: string,
    fn: F,
): F {
    return ((...args: Parameters<F>) => {
        const root = rootOfInputs(name, args);
        const result = fn(...args);
        rootResult(result, root);
        return result;
    }) as F;
}
