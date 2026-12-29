import type { ShorelineNode, SourceSpan } from '@shoreline/lang';

/** What the walk needs to know of a value's type. */
export interface TypeFacts {
    /** `any` or `unknown`: could be anything. */
    unknown: boolean;
    /** A number, string, boolean, `undefined`, `null` or `void`. */
    plain: boolean;
    /** `undefined` or `null`. */
    nullish: boolean;
    /** The qualified name of the type's alias, or else of its symbol. */
    name?: string;
    /** The name of the type's own symbol. */
    symbol?: string;
    /** A union's members. */
    union?: readonly TypeFacts[];
    /** An array's or tuple's element types. */
    elements?: readonly TypeFacts[];
    /** Whether it is an output or collection: it has a `track` member and is no picture. */
    output: boolean;
}

/** What the walk asks a checker about values of the patch. */
export type TypeOf = (value: ShorelineNode) => TypeFacts;

/** A module call whose channels depend on a file it plays. */
export interface FileCall extends SourceSpan {
    /** Offset of the position V8 names the call by. */
    anchor: number;
    module: string;
}

/** One value of a patch. A hint for it goes at its end. */
export interface SignalSite extends SourceSpan {
    /** Offset of the position V8 names the call that reads the value by. */
    anchor: number;
    /** Matches `OutputResolutionRecord.slot`. */
    slot: string;
    /**
     * The output the value stands for, or null when only a run can tell;
     * absent when the value is not a module root.
     */
    output?: string | null;
    /**
     * Whether the value reaches an input that folds it to mono while it may
     * be stereo, so `.mono()` belongs after it.
     */
    fold: boolean;
    /**
     * When the value folds because files may be stereo, the module calls
     * playing them: the value is mono when a run finds every one of them mono.
     */
    foldCalls?: readonly FileCall[];
    /**
     * Whether writing `._<name>` or `.mono()` straight after the value
     * applies to it: true of a name, a member or a call, not an array.
     */
    insertable: boolean;
}
