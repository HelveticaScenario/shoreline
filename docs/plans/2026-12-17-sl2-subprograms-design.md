# Shoreline `.sl2` Sub-Programs, Patch Slots & Multiplayer Architecture

## Goals & Locked Decisions

This design evolves `.sl2`, the patch graph, the Rust mixer/runtime, and multiplayer sessions so that **patch updates apply cleanly even when parts of the file are invalid or incomplete**, while guaranteeing strict module ownership and smooth live performance.

### Confirmed Product Decisions

1. **Sole dialect (`.sl2`)**: Retire the legacy `.sl` dialect so every patch uses `.sl2` rules (top-level `const`, track labels, void global calls, `type`/`interface`, anonymous block expressions, binding-scoped module IDs, no user `{ id }`, no `$cycle` global).
2. **Error gating (Performer-first)**: Only **syntax errors, structural validation errors, and runtime/graph errors** block a slot from updating. Soft TypeScript type warnings remain editor diagnostics and do **not** block live execution.
3. **No explicit `$hole` / `?` syntax**: Holes arise naturally from incomplete/broken or never-materialized slots — no extra hole syntax to learn.
4. **Pure-blueprint patterns (Option 1B)**: Patterns (`$`...``) are immutable data blueprints. They materialize into `$cycle` modules strictly inside the **consuming slot**, memoized per `(slotId, patternPayload)`. Two reads inside one track share one `$cycle`; two different tracks each own their own `$cycle`, eliminating cross-slot module ownership leaks.
5. **Video**: Video stays inside `const` block expressions (`const video = { ... }`) for now; a dedicated video track/compositor mixer is out of scope.
6. **Shared `const` edits in multiplayer**: Editing a shared `const` automatically updates all valid dependent tracks, and **blocks** the `const` update if any dependent track currently has an error (preventing version splits across tracks).
7. **Scoped editor views**: Use **Monaco Folding** (unowned tracks fold to a 1-line header with owner/status indicator so their existence and name remain visible without clutter).
8. **Rust slot isolation sequencing**:
    - **Stage 1 (Phase 2)**: Main-thread `SlotRegistry` + first-class Rust `PatchMixer` / `SlottedPatchGraph` / `ControlGroupSpec` + existing atomic whole-patch husk swap.
    - **Stage 2 (Phase 4)**: True audio-thread per-slot isolation with fixed typed slot boundaries and per-slot quantized swap queues.
9. **Bidirectional focus**: Every slot commit emits a structured **`PatchUpdateDiff`** alongside first-class `SlottedPatchGraph` metadata, laying the foundation for a future **display-only Performance Window dialect** and **live visualizations of what changed on each patch update**.

---

## Hard Safety Invariants

1. **No module splitting, duplication, or orphaning across tracks**:
    - Every slot executes inside an isolated `SlotGraphBuilder(slotId)` that can only emit module IDs prefixed `${slotId}/<type>-<n>`.
    - Patterns materialize strictly inside the consuming slot's `SlotGraphBuilder` (memoized per `(slotId, payload)`).
    - Exported `const` values are frozen; downstream tracks cannot mutate shared objects or emit modules into an upstream `const` slot.
    - Within-slot state transfer reconciliation (`reconcilePatchBySimilarity`) runs strictly inside each updated slot (`oldSlot.modules` ↔ `newSlot.modules`). Untouched slots keep 100% identity remaps.
    - **Snapshot Pinning**: If an upstream DSP `const` is deleted or broken while a dependent `StaleRunning` track still cables to its modules, the live `SlotRegistry` retains the upstream `const`'s last-good `SlotSnapshot` via reference counting until every dependent track updates without it.
    - **Atomic `const` Cone Commits**: Updating a `const` commits the `const` and all its hard dependents together; if any dependent fails, the cone rolls back so two tracks never run mixed `v1`/`v2` copies of one `const`.
2. **Strict upstream error propagation**:
    - Hard edges (`const` value/signal references) propagate errors transitively: any syntax, structural, or runtime error in `const A` marks every transitive dependent `upstream_error` and holds their last-good running snapshots, while unrelated tracks update freely.
    - Symbolic mixer edges (`TrackTap`, `$group` parent `kick$drums:`, `$bus` sends) bind to a track's fixed mixer boundary. A `StaleRunning` track keeps its live mixer boundary intact, so other tracks referencing it can still update; a `Hole` track (never materialized) blocks dependents.
3. **Active code-as-tree mapping**:
    - One reactive **`PatchDocumentTree`** maps every top-level slot (`const`, `track`, `group`, `bus`, `globalSetting`, `type`, `broken`), its span, its hard & symbolic dependencies, its validity state, and its runtime status.
4. **Real-time audio safety**:
    - Zero audio-thread allocation/deallocation (CI-gated by `alloc-detector`), pre-allocated husk swaps via `garbage_tx`, `SwapGlide` continuity, and native zero-crossing closing gates.

---

## Architecture Overview

### 1. `@shoreline/lang`: `PatchDocumentTree` & Hardened Recovery

- **`src/lang/slotTree.ts`** (`buildPatchDocumentTree(parsed, validation)`):
    - Partitions a parsed `.sl2` `Program` + `broken: BrokenStatement[]` into ordered **`PatchSlotNode`** entries:
        - `slotId`: canonical key (`const:<name>`, `track:<name>`, `setting:<calleeName>`, `type:<name>`, `broken:<index>`).
        - `kind`: `'const' | 'track' | 'group' | 'bus' | 'globalSetting' | 'type' | 'broken'`.
        - `span`: `{ start, end }` (plus `fullSpan` including leading `// @collapsed` / contiguous doc comments).
        - `deps`:
            - `consts: readonly string[]` — direct references to top-level `const` bindings (via `ScopeIndex`).
            - `types: readonly string[]` — direct references to top-level `type` / `interface` declarations.
            - `trackTaps: readonly string[]` — symbolic references to top-level track names.
            - `groupParent: string | null` — `$group` target from `label.parsed.group`.
            - `busSends: readonly string[]` — symbolic `$bus` targets referenced in `.track({ sends })`.
        - `diagnostics`: syntax (`SL1000`), validation (`SL1001`–`SL1008`), and control errors scoped to this slot.
        - `validity`: `'valid' | 'syntax_error' | 'validation_error' | 'upstream_error'`.
        - `upstreamBlockers: readonly string[]` — transitive upstream `const` slot IDs that caused `upstream_error`.
    - Computes transitive hard-dependency closure (`dependentsOf(slotId)`, `dependenciesOf(slotId)`), and detects duplicate global settings (`$setTempo`, `$setMainGain`, etc.).
- **Hardened statement recovery** (`src/lang/statementRecovery.ts`):
    - Strengthens `nextRun` in `.sl2` so column-0 top-level starters (`const `, `type `, `interface `, `$set...`, `label:`) cleanly terminate a broken preceding slot even when unclosed `{`/`(` appear inside the broken slot.
- **Per-slot lowering** (`src/lang/lowerSlots.ts`):
    - Lowers a requested subset of valid slots (plus their upstream `const` definitions) into isolated runtime JS units with `SpanMap` / `PatchPositions` intact, while skipping broken/errored slots cleanly so valid slots compile even when the rest of the file has syntax errors.

### 2. DSL Runtime: Pure-Blueprint Patterns, Isolated Execution & `SlotRegistry`

- **Pure-blueprint patterns (`src/main/dsl/patterns.ts`)**:
    - In `.sl2`, `cycleOf(pattern)` keys its memoization map by `(activeBinding, payload)` instead of switching back to `BUILT_IN_BINDING`. Every `$cycle` is created inside the consuming slot (`<consumerSlot>/$cycle-<n>`).
- **Per-slot isolated execution (`src/main/dsl/slotExecutor.ts`)**:
    - Evaluates each valid top-level slot in topological order inside an isolated binding scope (`SlotGraphBuilder(slotId)`):
        - Global setting calls (`$setTempo`, `$setMainGain`, `$setTimeSignature`, `$setGroove`) are only allowed in top-level `globalSetting` slots (throws if called inside a `const` or track).
        - Each `const` slot produces `{ modules, jsValue }` with plain objects/arrays frozen to prevent cross-slot mutation.
        - Each `track`/`group`/`bus` slot produces its own `SlotGraph` (modules, channel strip spec, scopes, controls, inline panels) and cannot mutate other slots.
        - Any runtime error thrown inside slot `S` rolls back `S`'s builder cleanly, marks `S` `runtime_error` (propagating `upstream_error` to `S`'s hard dependents), and lets unrelated slots finish!
- **`SlotRegistry` & Snapshot Pinning (`src/main/dsl/slotRegistry.ts`)**:
    - Tracks per-buffer committed `SlotSnapshot`s (`slotId → { version, sourceHash, modules, strip, controls, scopes, pinnedUpstreamVersions }`).
    - Given a partial evaluation result (and optional `targetSlotIds` filter for multiplayer claims):
        - Applies valid updated slots atomically per hard-dependency connected component (if any dependent of a modified `const` is errored, blocks that `const` cone so no version split occurs).
        - Retains last-good `SlotSnapshot` for `StaleRunning` slots and ref-count pins any deleted/broken upstream `const` snapshots still referenced by a `StaleRunning` slot.
        - Runs within-slot `reconcilePatchBySimilarity` strictly on updated slots (identity remaps for untouched slots).
        - Emits a structured **`PatchUpdateDiff`** (`addedSlots`, `updatedSlots`, `removedSlots`, `staleSlots`, `holeSlots`, `changedModules`, `changedRoutes`) for UI status badges and future Performance Window visualizations.

### 3. First-Class Rust `PatchMixer`, `SlottedPatchGraph` & `ControlGroupSpec` (Phase 2)

- Promote tracks, channel strips (`gain`, `pan`, `spread`, `mute`, `solo`, routing, sparse `sends`), groups, buses, master insert, `TrackPort` cables (`Audio | Active | Level | Panning`), and `ControlGroupSpec` into first-class Rust/N-API patch structures.
- Replace synthetic `__vu*` module generation in `GraphBuilder.toPatch()` and `_trackGate` pattern-matching in `track_gates.rs` with native `PatchMixer` channel strips + `GraphCommand::MixerEdit`.
- Keep Stage 1 on the proven atomic whole-patch husk swap; add Stage 2 audio-thread isolated `LiveSlot` maps + per-slot quantized triggers in Phase 4.

### 4. Always-On Yjs, Multiplayer Claims & Scoped Folding Views (Phase 3)

- Move `Y.Doc` buffers to always-on (solo + session), unifying `Y.RelativePosition` anchors, `Y.UndoManager` (with `EditGesture` coalescing), and `controlCommit` writeback.
- Replace whole-file `SessionPlaybackCommand.source` with Host-validated **`SessionSlotUpdate`** + deterministic **`CommittedSlotStore`** (so late joiners and peers stay bit-for-bit synced even when the Yjs buffer has broken tracks).
- Add session CRDT track claiming / auto-claiming (`Y.Map`) and Monaco **Folding** scoped views (1-line folded headers for unowned tracks with owner + live/stale status badges).

---

## Phased Delivery Plan

| Phase        | Scope & Deliverables                                                                                                                                                                                                                                                                                                                               | Status          |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| **Phase 1A** | `PatchDocumentTree`, hardened `.sl2` statement recovery, per-slot lowering (`lowerSlots`), pure-blueprint patterns (Option 1B), per-slot isolated execution (`SlotRegistry`, Snapshot Pinning, atomic `const`-cone commits, `PatchUpdateDiff`), wired into runtime compiler & `app.ts` so broken tracks/consts never block unrelated live updates. | **In Progress** |
| **Phase 1B** | Make `.sl2` the sole patch format across the repo (remove `.sl` dialect branching, unify TS7 project dir, migrate remaining `.sl` doc examples/tests).                                                                                                                                                                                             | Next            |
| **Phase 2**  | First-class Rust `SlottedPatchGraph`, `PatchMixer` (tracks/groups/buses/sparse sends/native closing gates/`TrackPort`), `ControlGroupSpec`, `MixerEdit` RT commands.                                                                                                                                                                               | Planned         |
| **Phase 3**  | Always-on Yjs buffers, `SessionSlotUpdate` + `CommittedSlotStore`, track claiming / auto-claiming, Monaco Folding scoped views, slot status gutter/mixer badges.                                                                                                                                                                                   | Planned         |
| **Phase 4**  | Audio-thread isolated `LiveSlot` swaps + per-slot quantized triggers, Performance Window display-only dialect & `PatchUpdateDiff` live change visualizations.                                                                                                                                                                                      | Planned         |

---

## Error model (revised 2026-12-20)

Holding broken slots at their last good version is replaced by a simpler rule, so no performer is ever shown, or blocked by, someone else's errors:

- **Every update is all or nothing.** A syntax, validation, runtime or engine graph error anywhere in the program an update would play refuses the whole update; the playing patch carries on. Solo updates and starting a patch that is not playing follow this rule over the whole buffer.
- **A session update is built from its sender's edits alone.** The host merges only the sender's claimed slots and facets onto the committed patch (`SlotRegistry.planMerge` with targets, `spliceSlotFacets` per facet), so other performers' uncommitted edits, valid or broken, never enter it. Any error in the result is the sender's, refuses the sender's update, and is shown to the sender only.
- **An edit belongs to its last editor.** Nobody claims or releases one by hand: it ends when it is applied or reverted. A performer who leaves keeps their pending edits, shown as orphaned, and gets them back on rejoining, since the host restores the peer id behind their guest key. Until then they enter only an update by a performer with nothing of their own pending.
- **Other performers' syntax errors are left out, not held.** While the playing buffer does not parse, the host rebuilds each slot that does not parse as the sender left it (`PeerEditHistory`, `ownBuffer`), without the edits others made since the buffer last parsed. A value both the sender and someone else edited there goes to whoever edited it last, as a claim would: as it reads live for the sender, otherwise as it was when the buffer parsed, so a run never plays a mix of two performers' keystrokes. Slots that parse keep their live text, whose facets the claims divide. A syntax error left after that is the sender's own and refuses the run.
- **An edit that leans on another performer's unfinished change fails with it.** If the sender's edit sits inside, or reads a name from, text another performer has not committed, the sender's candidate fails to parse or run and the update is refused, rather than half-applying.

This removes snapshot pinning, atomic `const`-cone blocking, swallowed-slot holds, and the `stale`/`hole` slot statuses with their editor markers.
