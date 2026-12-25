import type { SourceSpan, Statement } from '../ast';
import type { BrokenStatement, ParseResult } from '../parser';
import type { ValidationResult } from '../validator';

export type PatchSlotKind =
    | 'const'
    | 'statement'
    | 'track'
    | 'group'
    | 'bus'
    | 'globalSetting'
    | 'globalCall'
    | 'type'
    | 'broken';

export interface SlotDependencies {
    /** The slots that declare the values this slot's code names. */
    readonly consts: readonly string[];
}

/** A top-level statement of the patch, or a stretch of text that does not parse. */
export interface PatchSlotNode {
    /**
     * What the slot declares or does: `const:x`, `track:bass`,
     * `setting:$setTempo`, `call:console.log`, `stmt:cfg`, `type:T`. Text that
     * does not parse has the key it would have when it does, as far as its text
     * tells; otherwise `broken`.
     */
    readonly key: string;
    /**
     * Canonical slot ID: the key, with `#1`, `#2`, … by how many earlier slots
     * share it, so an ID changes only when a slot with the same key is added or
     * removed above it. Broken text without a key of its own is `broken:<n>`.
     */
    readonly id: string;
    readonly kind: PatchSlotKind;
    /** Top-level declared name for `const`, `track`/`group`/`bus`, `type`, or recovered broken decl; null otherwise. */
    readonly name: string | null;
    /** All top-level value binding names declared by this slot (e.g. `['a', 'b']` for `const { a, b } = ...`). */
    readonly declaredNames: readonly string[];
    /** True for a `function` declaration, which is hoisted above every slot that reads it. */
    readonly hoisted: boolean;
    /** Exact AST or broken span in source UTF-16 offsets. */
    readonly span: SourceSpan;
    /** Exact source slice (`source.slice(span.start, span.end)`). */
    readonly sourceText: string;
    /** Strict top-level statement, or null for broken spans. */
    readonly node: Statement | null;
    /** Non-null when this slot came from a `BrokenStatement` span. */
    readonly broken: BrokenStatement | null;
    readonly deps: SlotDependencies;
}

export interface PatchDocumentTree {
    readonly source: string;
    readonly parsed: ParseResult;
    readonly validation: ValidationResult;
    /** Top-level slots in source order. */
    readonly slots: readonly PatchSlotNode[];
    /** Slots indexed by canonical `id`. */
    readonly byId: ReadonlyMap<string, PatchSlotNode>;
    /** All transitive hard upstream `const` dependencies of `slotId`, in source order. */
    transitiveHardDependencies(slotId: string): readonly string[];
}

/** Global void calls that configure patch-wide settings rather than general side effects. */
export const GLOBAL_SETTING_CALLEES: ReadonlySet<string> = new Set([
    '$setTempo',
    '$setMainGain',
    '$setTimeSignature',
    '$setGroove',
    '$setEndOfChainCb',
]);
