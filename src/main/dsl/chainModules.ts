/**
 * Chain modules: every module whose first argument is a signal is also a
 * method of collections, with the receiver as that argument, so
 * `sig.lpf('800hz')` is `$lpf(sig, '800hz')`. A dotted module nests the same
 * way: `sig.mi.chorus()` is `$mi.chorus(sig)`.
 *
 * The methods live on the collection prototype, which every builder shares, and
 * each call finds its function through the receiver's own builder.
 */

import { carrySignalRoot } from './signalRoots';
import { ModuleTree, moduleTree } from './moduleTree';
import { outputSetOf } from './outputResolution';
import type { ProcessedModuleSchema } from './paramsSchema';
import { qualifiesForChain } from './paramsSchema';

/** A module factory or DSL helper that takes the chained signal first. */
export type ChainFunction = (self: unknown, ...args: unknown[]) => unknown;

/** What a receiver's builder provides to its chain calls. */
export interface ChainHost {
    /** The function behind chain path `path` (`lpf`, `mi.chorus`). */
    chainFunction(path: string): ChainFunction;
}

export interface ChainTarget {
    /** The prototypes that take the chain methods. */
    prototypes: readonly object[];
    /** Prototypes below those, whose members would shadow a chain method. */
    subclasses: readonly object[];
    /** The host of `receiver`, or undefined for an empty collection. */
    hostOf(receiver: unknown): ChainHost | undefined;
    /** What a chain call on a receiver without a host returns. */
    empty(): unknown;
}

const DRY = new WeakMap<object, unknown>();

/** The receiver of the chain call that made `value`, which `.wet()` fades against. */
export function drySourceOf(value: object): unknown {
    return DRY.get(value);
}

/** Give `copy` the dry source of `value`, so `.wet()` works on either. */
export function carryDrySource(copy: object, value: object): void {
    if (DRY.has(value)) {
        DRY.set(copy, DRY.get(value));
    }
}

/**
 * A chain call's `result` came from `receiver`: `.wet()` fades against it,
 * and the result is rooted at the bus or group the receiver is. Both hold
 * for a module's set of outputs and for each output named explicitly.
 */
function follow(result: unknown, receiver: unknown): void {
    if (typeof result !== 'object' || result === null) {
        return;
    }
    const outputs = Object.values(outputSetOf(result)?.values ?? {}).filter(
        (output): output is object =>
            typeof output === 'object' && output !== null,
    );
    for (const signal of [result, ...outputs]) {
        DRY.set(signal, receiver);
        carrySignalRoot(signal, receiver);
    }
}

export interface ChainInstaller {
    /** Install a method for every chainable module among `schemas`. */
    addModules(schemas: readonly ProcessedModuleSchema[]): void;
    /** Install chain method `name` for a DSL helper the host provides. */
    addMethod(name: string): void;
}

export function createChainInstaller(target: ChainTarget): ChainInstaller {
    const paths = new Set<string>();
    /** Each chain path, by its segments. */
    let tree = new ModuleTree<string>();
    const installed = new Set<string>();

    const call = (receiver: unknown, path: string, args: unknown[]) => {
        const host = target.hostOf(receiver);
        if (!host) {
            return target.empty();
        }
        const result = host.chainFunction(path)(receiver, ...args);
        follow(result, receiver);
        return result;
    };

    /** What `receiver` has at `entry` of the tree. */
    const member = (
        receiver: unknown,
        entry: string | ModuleTree<string> | undefined,
    ): unknown => {
        if (typeof entry === 'string') {
            return (...args: unknown[]) => call(receiver, entry, args);
        }
        // Unknown names and symbols read as undefined, so `then` and
        // iterator probes stay inert.
        return (
            entry &&
            new Proxy(
                {},
                {
                    get: (_target, prop) =>
                        typeof prop === 'string'
                            ? member(receiver, entry.get(prop))
                            : undefined,
                },
            )
        );
    };

    const define = (name: string, descriptor: PropertyDescriptor): void => {
        if (installed.has(name)) {
            return;
        }
        for (const proto of [...target.prototypes, ...target.subclasses]) {
            if (name in proto) {
                throw new Error(
                    `Chain method "${name}" collides with a built-in member of a collection`,
                );
            }
        }
        for (const proto of target.prototypes) {
            Object.defineProperty(proto, name, {
                configurable: true,
                ...descriptor,
            });
        }
        installed.add(name);
    };

    const addMethod = (name: string): void =>
        define(name, {
            value(this: unknown, ...args: unknown[]) {
                return call(this, name, args);
            },
            writable: true,
        });

    return {
        addMethod,
        addModules(schemas) {
            for (const schema of schemas) {
                if (qualifiesForChain(schema)) {
                    paths.add(schema.name.slice(1));
                }
            }
            tree = moduleTree([...paths].map((path) => [path, path]));
            for (const [name, entry] of tree) {
                if (entry instanceof ModuleTree) {
                    define(name, {
                        get(this: unknown) {
                            return member(this, tree.get(name));
                        },
                    });
                } else {
                    addMethod(name);
                }
            }
        },
    };
}
