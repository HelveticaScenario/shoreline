import type { ParamRef } from './paramRefs';
import type { SlotStep } from '@shoreline/lang';

/** The params the arguments of one call set. */
export interface ResolvedCall {
    /** The param the argument at `index` sets; null when no control drives it. */
    argParam(index: number): ParamRef | null;
    /**
     * The param a value at `path` inside the argument at `index` sets: an
     * element of a poly array, a tuple position, an option member. Null when no
     * control drives it.
     */
    slot(index: number, path: readonly SlotStep[]): ParamRef | null;
    /**
     * The option object argument `index` accepts, by member key (null for a
     * member no control drives), or null when it takes none.
     */
    options(index: number): ReadonlyMap<string, ParamRef | null> | null;
    /**
     * Names the first `argCount` arguments set, which an option object must not
     * set again.
     */
    positionalNames(argCount: number): ReadonlySet<string>;
}
