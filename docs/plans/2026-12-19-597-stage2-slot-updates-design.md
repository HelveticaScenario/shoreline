# Issue #597 Stage 2: Per-Slot Engine Updates

A run that changes only some slots (top-level patch statements) and keeps the
playing patch's wiring swaps those slots in alone on the audio thread, each
waiting on its own trigger. Everything else takes the whole-patch path. The
engine decides which path a run takes, so the renderer and session code send
one patch graph per run as they do now.

## User-visible behaviour

- **Sessions.** Peer A runs a change to `bass` for the next beat and peer B
  runs a change to `drums` for the next bar. Each lands at its own time; B's
  run neither replaces nor delays A's. Every guest applies the same slot
  updates at the same bars.
- **Solo.** A track queued for the next bar stays queued when another track is
  run, at once or quantized. Running the same track again replaces its queued
  change with the new one, at the new trigger.
- **Status stays true.** A slot's gutter highlight, "synced" status and the
  run's sliders and scopes appear when its update actually fires on the audio
  thread, never when it is only queued, and a queued slot update that never
  fires (stop, cancel, a whole update replacing it) leaves the slot showing
  what plays.
- **Structural runs.** A run that rewires cables, adds or removes tracks or
  modules, changes the mixer, scopes, control groups, lane counts, MIDI
  devices or the clock (`$setTempo`, `$setTimeSignature`, `$setGroove`) is a
  whole-patch update. It never lands before a slot update already queued: it
  lands with the latest of them, carrying their changes.
- Slider, toggle and mixer edits made while a slot update waits reach both the
  playing module and the queued one, so neither the edit nor the queued
  change is lost. A mute or solo click rebuilds the strip mute modules a
  waiting slot run holds as well as the playing ones.

## Data flow

1. The renderer or the session runner sends a run as today (`DSL_EXECUTE`,
   `SessionPlaybackCommand`). `registryFor` plans it against the ledger's
   **latest submitted** text of each slot: the played baseline overlaid by
   every pending run that is still queued for that slot. A slot whose text equals its
   queued text is unchanged, so the run does not touch it.
2. Main compiles the full merged patch and prepares it off the main thread
   (`preparePatchAsync`) exactly as today.
3. `commitPreparedPatch` (and `updatePatch`, which prepares then commits) asks
   the engine's router (`slot_routing.rs`) for a route:
    - **Slots**: the prepared patch is slot-isolated (rule below). The router
      takes the changed slots' already-built modules out of the prepared patch,
      sends one `QueuedSlotUpdate` per changed slot tagged with the run's
      `update_id`, records a `PendingSlotRun` main-side, and drops the rest of
      the prepared patch on the main thread.
    - **Whole**: as today, except its trigger is raised to the latest trigger
      of any queued slot update (`Immediate < NextBeat < NextBar`; `at_bar` by
      value), so it never lands before one.
4. The result (`PatchCommit`) reports `route`, the effective trigger and
   `atBar`, whether the run waits (`queued`), and for a slot run the ids of
   the slots it sent (`slots`). `DSLExecuteResult` carries `route`,
   `trigger`, `atBar` and `queued` to the renderer.
5. When a slot update fires, is superseded, goes stale, is discarded (stop,
   cancel, whole swap) or is dropped (queue full), the audio thread pushes a
   `SlotOutcome { update_id, slot_index, kind }` (plain `Copy`, no allocation)
   onto a new SPSC ring of 128 entries. Every main-thread engine entry point
   that prunes patches, and `getModuleStates`, drains it into the
   `UpdateLedger`, which:
    - copies a fired slot's params into `patches[0].modules`, so later control
      edits rebuild from what plays;
    - promotes the run's pending editor-state metadata (`$seq`, `$keyframes`,
      `$eq`, `$pianoroll` highlights) for the fired modules;
    - writes `last_landed_update_id` (the most recent update of either kind to
      land), which video taps, video CV and MIDI pruning use.
6. `synth.updateOutcomes(ids)` answers `pending | applied | cancelled` per run
   (with `firedSlots`), for whole updates from the applied/cancelled ids and
   for slot runs from the ledger. Main and the renderer settle pending runs
   with it.

### The slot-isolation rule

A run takes the slot route when, against the playing patch (`patches[0]`):

1. no whole update is queued, the playing patch has applied on the audio
   thread, and the run neither starts playback nor resets the clock;
2. both patches have the same module ids and types, no id remaps, the same
   scopes, VU meters, mixer, slots (ids, kinds, module ids, deps) and control
   groups, the same wanted MIDI devices, and every sample and drawing the
   prepared patch holds is the one already loaded (pointer-equal);
3. the cable edge set is the same, so the processing order and feedback cycles
   hold (the prepared patch records its sorted edge list in `SettledPatch`);
4. the prepared patch's `Settlement` equals the playing one (lane counts,
   channels, processing modes, bounds and connected outputs; `SettledModule`
   records each module's lane count for this);
5. every changed module belongs to a slot that does not own `ROOT_CLOCK`.

A module is changed when its params differ from its latest submitted params
(the playing params overlaid by any `PendingSlotRun` holding it), leaving out
`__argument_spans`: an edit above a slot moves its spans without changing what
it plays, and the editor's tracked highlight anchors already follow the edit,
so the slot stays unsent. Rule 4
replaces both `WiringShape` and the `STRUCTURAL_PARAM_KEYS` denylist: whatever
the param, a change that would settle any module differently fails the rule,
and one that cannot is safe to swap in place, since it is exactly what a
whole update would build.

## Modules

### Engine (`crates/modular`)

- `slot_routing.rs` (new): `changed_slots` (the isolation rule, returning the
  changed slots or none for a whole route), `commit_slots` (building the
  `SlotUpdate`s from prepared modules), `behind_waiting_runs` (raising a whole
  update's trigger) and `Wiring`, the edges, scopes, meters, MIDI devices and
  resources the rule compares. Tests in `slot_routing_tests.rs`.
- `render_swaps.rs` (new): finds the whole and slot swaps due in a render
  range and applies them; slot updates due on the sample a whole update swaps
  fire first, against the patch they were settled for.
- `update_ledger.rs` (new): `UpdateLedger` (one record per run, each sent
  slot with its module ids and outcome; a full ledger forgets a settled run
  first), outcome draining, params and metadata promotion,
  `update_outcomes`. `PendingSlotRun` keeps only a waiting run's trigger and
  module params. `slot_outcomes.rs`: `SlotOutcome` and its ring. Napi `update_outcomes` lives in a `#[napi] impl` block
  here, so `lib.rs` does not grow.
- `commands.rs`: `SlotUpdate` gains `update_id` and `slot_index`;
  `SingleModuleUpdate` may target a queued slot update by `update_id`.
- `slot_update_queue.rs`: pushes an outcome for every slot update leaving the
  queue; `apply_patch_update` reports the ones it discards; a
  `SingleModuleUpdate` for a queued slot update swaps its module in the queue
  entry, and one for a slot run that fired since it was built (the audio
  thread keeps the last 32 fired run ids) swaps into the playing patch.
- `patch_edits.rs`: `PatchEditState` keeps `pending_slots`; `targets(id)` also
  yields a pending slot run holding `id`; `SettledPatch` stores its edge list.
- `prepared_patch.rs`: `commit_prepared_patch_with_start` routes first;
  `ModuleStateMetaCache` keeps slot-run metadata pending by `update_id`.
- `modular_runtime::patch`: `Settlement`, `PatchBounds`, `SettledModule`
  derive `PartialEq`.
- Transport snapshot: `last_landed_update_id`.

### Main (`src/main`)

- `updateLedger.ts` (new, replaces `appliedPatchState.ts` and the submission
  list in `committedSlots.ts`): one list of submissions
  `{ updateId, route, sentSlots, changed, snapshots, graph, source, sourceId }`
  (`sentSlots` from `PatchCommit.slots`, every slot for a whole run), settled
  by `synth.updateOutcomes` whenever the ledger is read. `changed` is the set
  of slots whose text differs from `latestSubmitted` when the run is
  recorded. A whole run takes every slot; a slot run takes the slots it
  changed, less those it sent that never fired once it settles (and, for
  what plays, only fired ones while it waits). A changed slot it never sent
  (its modules came out the same) counts once the run applies. Runs fold
  into a base, oldest first, once they and every run before them settle. It
  answers `latestSubmitted(sourceId)` (planning baseline, per slot),
  `played()` (hosting adoption, status), `baseline()` (placement and
  buffer-switch detection: the module ids and wiring of what plays, which a
  slot run never changes) and `revise` (live control edits). `runOfPlan`
  builds a submission from a slot merge plan.
- `committedSlots.ts` keeps `registryFor` (a registry of `latestSubmitted`)
  and `applyLiveControl` (revising what plays and the waiting runs of its
  buffer, cancelled runs left out).
- `slotRunCommit.ts`, `patchSubmission.ts`, `sessionPatchStaging.ts`: pass
  the engine's commit into the result and the ledger; `waitsForBar` reads the
  commit's `queued`, so an `atBar` run counts as queued.
- `app.ts`, `videoBridge.ts`: video CV and taps follow `lastLandedUpdateId`.
- `firedSlots` reaches the renderer from `updateOutcomes` (IPC
  `SYNTH_UPDATE_OUTCOMES`), not from `DSLExecuteResult`: a run's slots fire
  after its result returns. `DSLExecuteResult.sentSlots` carries
  `PatchCommit.slots` for a slot run.
- `sessionCommits.ts` (`SessionCommits`): the session run commands handed to
  the renderer that it has yet to commit, by command `seq` (the renderer
  passes it as `DslExecuteRequest.sessionSeq`). A forwarded run's
  `DSL_EXECUTE` commits only once every run forwarded before it has, so a
  burst (a joiner's welcome) never cancels itself. `prepareSessionPatch`
  waits for them (at most 2 s) before discarding the staged patch and
  planning the next one. A run that has not reached `DSL_EXECUTE` 2 s after
  a wait began counts as lost and is forgotten; a stop command or leaving
  the session drops them all. The renderer applies remote playback
  commands in arrival order (`RemotePlaybackQueue`), a run that must open
  its session path first holding the ones behind it.

### Session (`src/main/session`)

- `hostPlaybackRunner.ts` over `hostRunQueue.ts` (`RunQueue`): runs go one
  at a time in request order. A newer run supersedes only its own sender's
  earlier runs, waiting or running; a superseded running run has its host
  prepare aborted and its asset barrier cancelled so the runs behind it
  start. Runs from other peers wait their turn, so A's run is never
  cancelled by B's. `cancelPending`, stop and session end supersede every
  run; renaming or deleting a buffer supersedes the runs of that buffer.
- `hostRunClock.ts`: a run moves the clock only when its rate differs from
  the **latest scheduled** rate (`next*` when a transition is pending, else
  the active rate). A run that keeps it leaves a pending transition where it
  is and lands no earlier than it, since it replaces the whole update
  carrying the transition on every engine. A run that changes it lands no
  earlier than the latest unlanded command's `atBar`, the bar the engine holds its whole update for; this
  holds for an immediate run too, which then carries that `atBar`. A run
  back to the active rate drops the pending transition at that bar. A run
  that starts playback or switches buffer, `resetSwitchToAwait` and the
  reset-switch clamp are unchanged.
- `hostRunTimeline.ts` (`RunTimeline`), owned by `hostPlayback.ts`: the
  latest command that has landed and every command committed after it, the
  first of which still waits. A run can land before an earlier one (an
  immediate run behind a run queued for the bar), so a joiner gets the last
  landed command before the first unlanded one as `lastPlayback` and every
  later command, landed or not, as the welcome's `pendingPlayback` (at most
  64), in seq order, which reproduces the sequence the other peers applied.
  Landed commands get their `atBar` in the join clock's bars. The landed
  command stays first however many wait; past 64 the oldest waiting ones
  are left out, their changes landing with a later command. A stop or a
  transport restart replaces every earlier command; live control edits and
  renames revise them all.

### Renderer

- `pendingRuns.ts` (`PendingRuns`, pure) and `hooks/usePendingRuns.ts`:
  the runs waiting on the audio thread, keyed by `updateId`, each settled
  from `updateOutcomes`, asked on the transport poll whenever its update ids
  move and every 250 ms besides. The newest run to play is shown: its UI,
  its error and its slot statuses, with the slots still waiting to fire
  (its own sent but unfired slots, and those older waiting runs sent) held
  at what they played (`SlotRunPayload.heldSlots`). An older run that fires
  after a newer one was shown only records its fired slots
  (`recordFiredSlots`) and disposes its UI. A cancelled run is disposed, and
  the running marker goes back to the newest run left when it was the
  newest. Stop clears the list and drops queries in flight.
- `usePatchRunner.ts` uses them, with the running buffer in
  `hooks/useRunningBuffer.ts`, the patch UI on screen in
  `hooks/useShownPatchUi.ts` and the editor-model helpers in
  `hooks/runEditorModel.ts`.
- The transport's queued indicator reads the engine's `hasQueuedUpdate`,
  which already counts waiting slot updates.

## Invariants

- No allocation or deallocation on the audio thread: slot updates, outcomes
  and edits to queued slot updates move boxes and `Copy` values only.
- Every slot update that reaches the audio thread yields exactly one outcome.
  A run still pending once a whole update newer than its base has applied
  counts as discarded, so a lost outcome cannot leave a run pending forever.
- A slot update applies only against the patch it was settled for
  (`base_update_id`), else it is stale.
- The router never sends a slot update while a whole update is queued, and a
  whole update never lands before a queued slot update, so landing order
  equals submission order whenever a whole update is involved. A whole update
  superseding a queued one keeps its own trigger while slot updates wait.
- `patches[0].modules` always holds the params the audio thread plays.

## Edge cases

- **Two runs of one slot**: the later replaces the earlier in the queue; the
  earlier reports `superseded` for that slot and still fires its other slots.
- **Broken code**: held and hole slots are unchanged against their latest
  submitted text and never sent; a slot that becomes a hole removes its modules, so that run is whole.
- **Renames**: a renamed track changes slot ids and module ids, so it is
  whole.
- **Stop / restart**: stop discards all queued slot updates (outcome
  `discarded`, settled main-side at once); the next run plans against what
  played.
- **Cancel queued (menu)**: discards queued whole and slot updates alike.
- **Cancelled compile**: never submitted, so never in the ledger.
- **Tempo changes**: always whole (`ROOT_CLOCK`), with `transport_meta`.
- **Buffer switch**: whole with clock reset; `resetSwitchToAwait` stays.
- **Peers joining**: see `hostPlayback.ts`; a joiner applying a landed command
  whose source already holds an unlanded slot's text hears that slot up to
  one bar early, then converges.
- **Peers leaving**: their queued runs stay queued; nothing is tied to the
  sender once committed.
- **Queue full (32)**: the update is dropped with outcome `dropped`; the slot
  shows its played text and the next run sends it again.
- **Diverged guest**: a guest whose engine routes a run whole lands it at the
  same bar unless one of its slot updates is later; it converges on the next
  run.

## What this deletes

- `slot_updates.rs`: `try_apply_slot_update`, `WiringShape`,
  `STRUCTURAL_PARAM_KEYS`, `param_wiring_signature`, the lane-count
  re-deserialization and the immediate-only stateful-module fallback (about
  200 lines); `get_patch_structure` moves to the tests that use it.
- Napi `update_slot` in `lib.rs` (about 25 lines) and its `index.d.ts` entry.
- `appliedPatchState.ts` (59 lines) and its test, and the duplicate
  submission bookkeeping in `committedSlots.ts`.
- The renderer's single-pending branches in `usePatchRunner.ts`.

The last step measures the deletions (`git diff --stat` on these files) and
reports them.

## Tests

- **Rust routing matrix** (`slot_routing_tests.rs`): param-only change routes
  slots; cable rewire, lane change (a pattern going to chords), a `min`/`max`
  change that settles bounds differently, added module, mixer change, scope
  change, MIDI device change, `ROOT_CLOCK` and a queued whole update each
  route whole.
- **Rust queue**: two runs on NextBeat and NextBar fire at their own samples;
  a whole Immediate update behind a NextBar slot update lands at the bar;
  outcomes for fired, superseded, stale, discarded (stop, cancel, swap) and
  dropped; a slider edit after a quantized slot fire keeps the fired params;
  an edit while queued reaches the queued module; `$seq` metadata promotes on
  fire.
- **Rust randomized** (seeded xorshift, no new dependency): random sequences
  of slot runs, whole runs, edits, stops and block renders; afterwards the
  main-side shadow params equal the audio thread's modules' params and every
  submitted slot update has one outcome.
- **Alloc gate**: the routing and queue tests run under
  `pnpm build-native-alloc` like the other swap tests.
- **TS ledger property test** (`updateLedger.fuzz.test.ts`, fast-check,
  `SHORELINE_FUZZ_RUNS`/`SEED`): random submits (whole and slot, random slot
  sets, two buffers) and outcomes and partial fires in any order the engine
  allows; `latestSubmitted`, `played`, its source and `baseline` match a
  per-slot model that never folds.
- **Host runner property test** (`hostRunOrder.fuzz.test.ts`): random run
  requests from several senders with random prepare delays; every run
  commits unless a later run from its own sender superseded it, and commits
  keep request order.
- **Clock**: `hostRunClock.test.ts` cases and a property test that a run not
  changing clock settings never moves a pending transition.
- **Two-peer session test** (`peerQueuedRuns.test.ts`, `sessionSim`): A
  NextBeat and B NextBar both commit at their own bars and every guest gets
  both in order; a joiner before, between and after them converges.
- **Staging order** (`sessionCommits.test.ts`, `slotRuns.test.ts`): the next
  session patch is staged only once the command before it committed.
- **Renderer** (`pendingRuns.test.ts`, `usePatchRunner.test.tsx`,
  `slotRunState.test.ts`): two pending runs settle independently, in either
  order, with held and late-fired slots.
- Each new test file runs in under 2 s.

## Open questions (defaults chosen)

1. Several whole updates queued at once (a FIFO): no; a newer whole update
   still supersedes a queued one and lands at the later bar, carrying it.
2. Rebasing a queued slot update onto an earlier whole update instead of
   delaying the whole update: no; the whole update waits (at most one bar).
3. Napi `updateSlot` for the song script (stage 5): not kept now; stage 5
   adds an entry point with a live caller when it needs one.
4. A run's slots fire together (same trigger, same sample); per-slot triggers
   within one run come with stage 5.
5. Changelog: one `Improved` entry for queued changes landing independently.
