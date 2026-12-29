import type { SourceSpan, Statement } from '../ast';
import type { BrokenStatement, ParseResult } from '../parser';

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

/** A top-level statement of the patch, or a stretch of text that does not parse. */
export interface PatchSlotNode {
    /**
     * Canonical slot ID: `<kind>:<key>` (`const:x`, `track:bass`,
     * `setting:$setTempo`, `call:console.log`, `stmt:cfg`, `type:T`). A key
     * that an earlier slot already has takes `#1`, `#2`, … by how many earlier
     * slots share it. The key comes from the statement alone, so an edit to
     * another changes an ID only by adding or removing a slot with the same
     * key above it. An alias (`import a = b`) is the exception: it is a type
     * where `b` is one. Text that does not parse keeps the ID it would have
     * when it does, as far as its text tells; otherwise it is `broken:<n>`.
     */
    readonly id: string;
    readonly kind: PatchSlotKind;
    /** Top-level declared name for `const`, `track`/`group`/`bus`, `type`, or recovered broken decl; null otherwise. */
    readonly name: string | null;
    /** All top-level value binding names declared by this slot (e.g. `['a', 'b']` for `const { a, b } = ...`). */
    readonly declaredNames: readonly string[];
    /** Exact AST or broken span in source UTF-16 offsets. */
    readonly span: SourceSpan;
    /** Exact source slice (`source.slice(span.start, span.end)`). */
    readonly sourceText: string;
    /** Strict top-level statement, or null for broken spans. */
    readonly node: Statement | null;
    /** Non-null when this slot came from a `BrokenStatement` span. */
    readonly broken: BrokenStatement | null;
}

export interface PatchDocumentTree {
    readonly source: string;
    readonly parsed: ParseResult;
    /** Top-level slots in source order. */
    readonly slots: readonly PatchSlotNode[];
    /** Slots indexed by canonical `id`. */
    readonly byId: ReadonlyMap<string, PatchSlotNode>;
}

/** Global void calls that configure patch-wide settings rather than general side effects. */
export const GLOBAL_SETTING_CALLEES: ReadonlySet<string> = new Set([
    '$setTempo',
    '$setMainGain',
    '$setTimeSignature',
    '$setGroove',
    '$setEndOfChainCb',
    '$v.setMainOpacity',
    '$v.setEndOfChainCb',
]);
