import type { ShorelineDiagnostic, SourceSpan, Statement } from '../ast';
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

/** Whether `kind` represents a mixer track (`track`, `group`, or `bus`). */
export function isTrackSlotKind(kind: PatchSlotKind): boolean {
    return kind === 'track' || kind === 'group' || kind === 'bus';
}

export type SlotValidity =
    'valid' | 'syntax_error' | 'validation_error' | 'upstream_error';

export interface SlotDependencies {
    /** Hard dependencies on top-level `const` slot IDs (`const:<name>`). */
    readonly consts: readonly string[];
    /** Type-only dependencies on top-level `type`/`interface` slot IDs (`type:<name>`). */
    readonly types: readonly string[];
    /** Symbolic `TrackTap` references to top-level track slot IDs (`track:<name>`). */
    readonly trackTaps: readonly string[];
    /** Parent `$group` track slot ID (`track:<groupName>`) when label has `$group`. */
    readonly groupParent: string | null;
    /** Symbolic `$bus` track slot IDs referenced in `.track({ sends })`. */
    readonly busSends: readonly string[];
}

export const NO_DEPENDENCIES: SlotDependencies = {
    busSends: [],
    consts: [],
    groupParent: null,
    trackTaps: [],
    types: [],
};

/**
 * The parts of a slot that follow from the patch text alone, whatever
 * diagnostics are attributed to it.
 */
export interface SlotShape {
    /**
     * Canonical slot ID: `<kind>:<key>` (`const:x`, `track:bass`,
     * `setting:$setTempo`, `call:console.log`, `stmt:cfg`, `type:T`). A key
     * that an earlier slot already has takes `#1`, `#2`, … by how many earlier
     * slots share it, so an ID changes only when a slot with the same key is
     * added or removed above it. Text that does not parse keeps the ID it
     * would have when it does, as far as its text tells; otherwise it is
     * `broken:<n>`.
     */
    readonly id: string;
    readonly kind: PatchSlotKind;
    /** Top-level declared name for `const`, `track`/`group`/`bus`, `type`, or recovered broken decl; null otherwise. */
    readonly name: string | null;
    /** All top-level value binding names declared by this slot (e.g. `['a', 'b']` for `const { a, b } = ...`). */
    readonly declaredNames: readonly string[];
    /** Upstream `const`/declaration slot IDs mutated by this slot (directly or via functions it runs). */
    readonly mutatedConsts: readonly string[];
    /** True for a `function` declaration, which is hoisted above every slot that reads it. */
    readonly hoisted: boolean;
    /** Exact AST or broken span in source UTF-16 offsets. */
    readonly span: SourceSpan;
    /** Span including attached leading `// @collapsed` directives. */
    readonly fullSpan: SourceSpan;
    /** Exact source slice (`source.slice(span.start, span.end)`). */
    readonly sourceText: string;
    /** Strict top-level statement, or null for broken spans. */
    readonly node: Statement | null;
    /** Non-null when this slot came from a `BrokenStatement` span. */
    readonly broken: BrokenStatement | null;
    /** Direct outgoing dependencies. */
    readonly deps: SlotDependencies;
    /** Callee name for `globalSetting` or `globalCall` slots, else null. */
    readonly calleeName: string | null;
}

export interface PatchSlotNode extends SlotShape {
    /** Syntax, validation, and extra slot-blocking diagnostics attributed to this slot. */
    readonly diagnostics: readonly ShorelineDiagnostic[];
    /** Validity after transitive upstream hard-dependency error propagation. */
    readonly validity: SlotValidity;
    /** Upstream `const` slot IDs causing `upstream_error`; empty otherwise. */
    readonly upstreamBlockers: readonly string[];
    /** Index into `validation.validTracks` for valid track/group/bus slots, else null. */
    readonly trackIndex: number | null;
}

export interface PatchDocumentTree {
    readonly source: string;
    readonly parsed: ParseResult;
    readonly validation: ValidationResult;
    /** Top-level slots in source order. */
    readonly slots: readonly PatchSlotNode[];
    /** Slots indexed by canonical `id`. */
    readonly byId: ReadonlyMap<string, PatchSlotNode>;
    /** Top-level value bindings (`const` and `track`/`group`/`bus`) indexed by `name`. */
    readonly byName: ReadonlyMap<string, PatchSlotNode>;
    /** Direct hard dependents (`upstreamConstSlotId -> dependentSlotIds`). */
    readonly hardDependents: ReadonlyMap<string, readonly string[]>;
    /** All transitive hard dependents of `slotId`, in source order. */
    transitiveHardDependents(slotId: string): readonly string[];
    /** All transitive hard upstream `const` dependencies of `slotId`, in source order. */
    transitiveHardDependencies(slotId: string): readonly string[];
    /** The slot enclosing UTF-16 offset `offset`, if any. */
    slotAtOffset(offset: number): PatchSlotNode | null;
}

export interface SlotTreeOptions {
    validation?: ValidationResult;
    /** Additional slot-blocking diagnostics (e.g. `runTable.controlErrors`, `unrunnableForms`). */
    extraDiagnostics?: readonly ShorelineDiagnostic[];
}

/** Global void calls that configure patch-wide settings rather than general side effects. */
export const GLOBAL_SETTING_CALLEES: ReadonlySet<string> = new Set([
    '$setTempo',
    '$setMainGain',
    '$setTimeSignature',
    '$setGroove',
    '$setEndOfChainCb',
]);
