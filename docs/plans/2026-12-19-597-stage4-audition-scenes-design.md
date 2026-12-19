# Issue #597 Stage 4: Audition, Cherry-Pick and Scene Pads

The History panel plays any node without touching the buffer, pulls single
slots from a node into the buffer, and launches scene tags as pads. An
audition is an ordinary run with a fixed source: it compiles, loads assets,
routes per slot and shows the slow-run indicator like any other run. The
buffer's own state (its committed baseline, claims, slot statuses and live
controls) stays at its **return point**, which the audition never moves.

## User-visible behaviour

- **Audition.** Every update row, every save row with a linked update, and
  the preview banner get a play button (`▶`). Click plays the node at the
  next bar, Shift-click at the next beat. A save plays its linked update; a
  save that never played (a stash, broken or unrun text) has no button.
- **While auditioning** the transport shows a chip, `▶ intro · Ana` (scene
  name, else the node's time; the launcher's name in a session), pulsing
  calmly while queued, with **Back to buffer** (Shift: next beat). The
  History panel marks the auditioned row as sounding and shows the same
  chip above its rows. The editor shows no run decorations, statuses,
  sliders or scopes for the audition, and the mixer and performance window
  show no tracks: none of those describe the buffer. They return with the
  run that ends the audition.
- **Ending it.** Back to buffer replays the return point (what the buffer
  played, live control edits included) at the next bar. Running the buffer
  (Ctrl+Enter, Update Patch) also ends it, planned against the return point,
  so a broken slot holds at the buffer's own last text, never the node's.
  Stop ends it. Auditioning another node while one sounds keeps the first
  return point.
- **Pull.** In the preview, a one-line zone above each slot that differs
  from the live buffer holds **Pull** (`Pull bass` replaces the buffer's
  `bass` text with the node's; `Pull pad` inserts a slot the buffer lacks
  after the nearest earlier slot of the node that the buffer has, else
  before the nearest later one, else at the end, separated by a blank line).
  Each Pull is one undo step through the shared document, so peers see it.
  In a session a Pull is the puller's edit, so it takes a claim exactly as
  typing does (last editor owns); the button's title says whose claim it
  takes. Inserting while the buffer has a syntax error is refused with the
  line to fix; replacing a slot the parser still finds is not.
- **Scene pads.** A strip at the top of the History panel shows a **Buffer**
  pad and one pad per scene name, ordered by name with numeric collation
  (`1 intro`, `2 drop`, `10 outro`). Click: next bar; Shift: next beat. The
  sounding pad is lit (`--palette-teal`); a queued pad's ring pulses slowly
  until it lands, holding a steady ring under `prefers-reduced-motion`. Keys
  `1`–`9` launch the first nine scene pads and `0` the Buffer pad while
  focus is in the panel and not in a text field. A scene on a save that
  never played shows a disabled pad.
- **Sessions.** An audition, a Back and a Pull go through the host like any
  run or edit, so every peer hears and sees them at the same bar, credited
  to who launched them. Guests can audition, go back and pull; tagging
  scenes stays the host's. Pads, chips and sounding rows update on every
  peer.

## Data flow

1. **Launch (solo).** `useAuditionActions` fetches the node's text
   (`HISTORY_SOURCE`) and calls the runner's `executeLocal` with
   `code: text`, the buffer's `sourceId` and `filePath`, no `uri`, `version`
   or `editorSource`, and `audition: { nodeId, label }`. `DslExecuteRequest`
   gains `audition?: AuditionMark` (zod-checked: id ≤ 64, label ≤ 80).
2. **Launch (session).** `session.playbackRun(relPath, trigger, play)` with
   `play: { kind: 'node', nodeId, label } | { kind: 'return' }`. The host's
   `HostPlaybackRunner` takes the source from `resolveRunSource`: the node's
   text from its history (`bridge.history.source`, a missing node refused
   with an error), or the baseline's source (`playback.returnSource`, the
   buffer's text when there is no baseline). A fixed source skips
   `scopeRun`, the doc re-read after asset sync and `controlQueue.clearBuffer`;
   after commit it calls `slotClaims.syncCommitted` (broadcasting a prune) in
   place of `settleCommittedRun`, so the sender's claims stay. The command
   carries `audition?: AuditionMark & { by?: string }`; the runner resolves
   `by` through its `peerName` dep (`peerNameIn` over the host's snapshot).
   Each peer's renderer applies it through `executeLocal` with that mark, as
   in step 1.
3. **Main, per run.** `recordCommit` passes `plays: { id, src: source }` to
   `history.noteSubmitted` and the request to `AuditionReturns.noteSubmitted`.
4. **History.** When a run with `plays` lands (a landing, never a control
   edit), the recorder, before applying any restore branch: marks `plays` sounding without appending when the
   played text equals `plays.src`; else appends a `u` whose parent is
   `plays` and marks it sounding. Neither moves the update head, so the next
   buffer run and Back follow the buffer's lineage. Back plays the head's
   text, so it sounds the head with no new node.
5. **Return point (solo, every peer's main).** `AuditionReturns` holds
   `{ since, point }`, the point being what the buffer last ran or null when
   nothing played before the auditions. The first audition submitted while
   none is held captures what plays and the newest buffer run waiting to,
   by their own texts; each buffer run submitted while one is held joins
   them, and the point is the newest the engine has not cancelled
   (`ledger.isCancelled`), so a cancelled run leaves it as it was. An
   audition is never a candidate, though it plays under the buffer's
   `sourceId`. `since` is the newest audition's update id: each audition
   submitted while one is held moves it, so a buffer run between two
   auditions does not release the point before the later audition lands.
   It clears on stop, when every audition it holds for was cancelled, and
   when a non-audition run submitted after `since` lands (`watchPlayed`,
   and checked again on every read). `registryFor` plans from it while held
   (no slots when the point is null). A live control commit reaching main
   revises the point and every buffer run, never an audition's
   (`isAudition`), queued or playing. IPC `AUDITION_RETURN()` returns
   `{ sourceId, source } | null` for Back.
6. **Return point (host).** `HostPlaybackController.finalizeRun` commits an
   audition's registry nowhere: `HostBaselines` keeps the buffer's
   baseline, so claims, facet tracking, live control commits and scoped runs
   stay against it, and the buffer stays the active one
   (`isPlayingBuffer`), while `soundingPath` follows what the engine plays
   for transport switches. `prepareRun` merges an audition over no slots
   (`PreparedRun.audition` carries the mark to `finalizeRun`, and no control
   edit is replayed into it); one whose plan is incomplete is refused. Each
   baseline keeps the source its last run played, revised by every live
   control commit with `patchRunSource` (by unique text, else by unique
   slot), and Back, whatever path it names, replays the active buffer's
   source as a fixed run. Only an edit no slot of the source holds uniquely
   falls back to the assembled snapshots: re-parsing `assembleSnapshots`
   output folds the `;` separator into the preceding slot's text, so every
   slot would read as changed against the buffer. A live control commit during an
   audition revises the baseline and its source, never the audition's
   command in the timeline. Starting to host cancels any run still waiting
   for its bar, which no command would carry to guests; hosting while
   auditioning adopts the
   return point as the baseline and the audition as the last playback, mark
   included: `createPlayingPatchReader(synth, ledger, returns)` adds
   `baseline: { snapshots, source }` and `audition` to `PlayingPatch`. A
   point held by another buffer than the playing one adopts an empty
   baseline, so Back then runs the buffer's text.
7. **Renderer state.** `auditionState.ts` (pure) keeps the pending runs'
   marks by `updateId` (`null` for a buffer run) and the sounding mark.
   `usePatchRunner` feeds it: a submitted run, a `show` settlement, a
   cancelled one, an immediate run and stop. `queued` is the newest pending
   run's mark (or `'buffer'`). `late` settlements change nothing. Every peer
   derives the same state from the commands it applies, joiners included.
8. **Audition UI.** A shown audition run calls `clearSlotRunState`, shows
   `auditionUi(bufferId, sourceId)` (no controls, no anchors, empty mixer)
   and sets the running buffer. Its failure is shown as a plain message
   (`Couldn't play intro: …`), never at editor positions.
9. **Pull.** `pullSlot(model, nodeText, slotId)` parses both texts at click
   time (`pullEdit`, over `slotChanges`), computes one edit, and applies it
   with `applyAsOneUndoStep(model, edits)`, which `restoreNode` uses too. A
   replacement covers the buffer slot's text without the whitespace around
   it (a slot that doesn't parse can span the newline that separates it
   from the next). An insertion after an earlier slot goes at the end of
   that slot's last line, so a trailing comment stays with its slot. The
   preview's re-diff (`previewHighlights`, whose `differing` lists the added
   and changed slots with their first lines) places the zones, so the pulled
   slot's zone goes away. Zones are rebuilt only when the differing slots
   change; every session snapshot updates the titles in place, so each
   names the claim the Pull takes (`pullClaimNote`: the slot's own claim
   and its facets' claims held by other players) and a refusal stays shown.
   Slots match by id only when the id is a name (a declared name or a
   global setting); an unnamed, repeated or unparsed slot is inserted,
   never put over a buffer slot that shares its positional id.

## Modules

- `src/shared/auditionTypes.ts`: `AuditionMark`, `RunPlay` and their zod
  schemas; `ipcTypes.ts` and `sessionTypes.ts` reference them.
- `src/shared/auditionIpc.ts`: `AUDITION_CHANNELS` and their handler types;
  `src/preload/auditionApi.ts`: `electronAPI.audition.returnPoint`.
- `src/main/audition/auditionReturns.ts`: `AuditionReturns`; its IPC handler
  in `auditionIpc.ts`. `committedSlots.registryFor` takes it, and
  `committedSlots.withLiveControl` is the control revision it shares with
  `applyLiveControl`. `historyWiring.commitLiveControl(intent, options)`
  commits into the ledger unless an audition plays, and into the point.
- `src/main/history/historyRecorder.ts`: `runs` keeps `plays`; the hint
  branch in `notePlayed` lives in `auditionNode.ts` (`soundAudition`), so
  the recorder (399 lines) only calls it. `historyRecorderTypes.ts`:
  `SubmittedRunOrigin.plays`.
- `src/main/patchSubmission.ts`: passes `plays` and notes the return point.
- `src/main/session/hostRunSource.ts` (new): `resolveRunSource`.
  `hostRunPrepare.ts` (new): `HostRunPrepare` (`prepareGuests`, the
  unindexed-asset memo and the host prepare's abort) and
  `matchManifestEntries` move out of `hostPlaybackRunner.ts` (462 lines),
  which gains the `play` argument and a `peerName` dep. `hostPlayback.ts`:
  an audition finalize skips the baseline commit; `returnSource(path)`.
  `hostRunCommand.ts` writes the mark.
  `hostRpc.ts`, `protocolSchemas.ts` (the RPC param and the playback
  command),
  `sessionManager.ts`, `guestSession.ts`, `preload.ts`: the `play` param and
  the command's `audition`. `hostAdoptPlaying.ts` and `playingPatch.ts`: the
  return point.
- Renderer `src/renderer/audition/`: `auditionState.ts` (pure reducer and
  store; `sounding` and `queued` are a mark, `'buffer'` or null),
  `useAuditionActions.ts` (`audition(target, trigger)`, `back(trigger)` and
  the `shoreline.auditionBack` command, registered in `auditionActions.ts`
  for the panel, the preview and the chip; a session Back names the
  running buffer's path), `AuditionChip.tsx` + `.css` (in
  `TransportDisplay.tsx` and the History panel), `auditionUi.ts`
  (`auditionUi` and `auditionFailure`).
- `src/renderer/app/hooks/runPayload.ts` (new): the payload block of
  `executeLocal` (`slotRunOutcome`, `buildPatchUi`) moves here and gains the
  audition branch, so `usePatchRunner.ts` (396 lines) does not grow; it
  takes `audition?` and reports to `auditionState`.
- `src/renderer/history/`: `ScenePads.tsx` + `ScenePads.css`,
  `scenePadList.ts` (pads from a `HistoryView`: name order, playable node,
  lit and queued, `launchPad`; its name keeps clear of `ScenePads.tsx` on
  case-insensitive file systems),
  `AuditionButton.tsx` (rows and banner), `pullSlot.ts`, `PullZones.ts`
  (view zones in the preview editor: `pointerEvents: auto`,
  `suppressMouseDown`, `position: relative`, `z-index: 10` on the zone
  node), `applyAsOneUndoStep.ts`. `HistoryPanel.tsx` mounts the strip and
  handles digit keys, skipping text fields with `surfaceCommands`'
  `isTextEntry`; `HistoryPreview.tsx` mounts the zones and the button.
- Colours from `tokens.css`: lit pad `--palette-teal` mixed into
  `--bg-surface`, queued ring `--palette-teal` at 60 %, disabled pad
  `--text-secondary`, chip as the run activity pill.
- `src/renderer/docs/guide/history.mdx`: "Auditioning", "Pulling a track"
  and "Scene pads" sections.
- Changelog: a `New` entry for audition and scene pads, a `New` entry for
  Pull. Stage 3's History entry stays as written.

## Invariants

- No engine change; an audition is one patch update like any other.
- An audition never edits the buffer, its baseline (`registryFor`, the
  host's `committedRegistries`), its claims or the history's update head.
- A history `u` is never appended for a landed audition whose played text
  equals its node's; one that differs is a child of that node.
- Every peer's audition state is a function of the commands it applied and
  their outcomes.
- A Pull changes only the pulled slot's span (or inserts one slot), as one
  undo step, through the same path as typing.
- No editor decoration, control or LSP run record describes an audition.

## Edge cases

- **Peers joining** mid-audition replay `lastPlayback` and pending commands
  with their marks, so the chip and pads match. **Leaving**: a leaver's
  audition keeps sounding under the name in its mark.
- **Concurrency.** Two peers launching pads: the host's `RunQueue` commits
  both in order; the later lands last and lights its pad. A buffer run
  during a queued audition: the newest pending decides `queued`. Back
  racing an audition: request order wins.
- **Broken code.** A node with any slot that no longer runs (a module
  changed) fails the run whole, solo and on the host alike, leaving
  everything as it was. A broken buffer slot in a run
  that ends an audition holds at the return point.
- **Renames.** Node ids are history-wide random ids, so marks survive file
  renames; a renamed track label is a different slot, so Pull inserts it
  beside the old one.
- **Stop / restart** ends the audition and clears the return point; the
  next run plans against what the ledger holds.
- **Tempo changes.** A node with another `$setTempo` changes tempo as any
  run does (whole update, host clock rules); Back restores the buffer's.
- **Cancelled runs** (superseded, Cancel Queued) leave the state as before;
  a cancelled Back keeps the audition sounding.
- **Another buffer playing.** Auditioning file A while B plays is a buffer
  switch (transport restarts, as running A does); Back returns to B.
- **Nothing playing.** No return point: Back runs the buffer's text.

## What this deletes

- `restoreNode.ts`'s inline undo-step code (into `applyAsOneUndoStep`).
- From `hostPlaybackRunner.ts`, about 130 lines into `hostRunPrepare.ts`.
- From `usePatchRunner.ts`, about 30 lines into `runPayload.ts`.

## Tests

- `auditionState.fuzz.test.ts` (fast-check, `SHORELINE_FUZZ_RUNS`/`SEED`):
  random submits (audition or buffer, immediate or queued), show, cancel and
  late settlements in any engine-allowed order, and stops; sounding and
  queued equal a model.
- `auditionReturns.fuzz.test.ts`: random audition and buffer runs, outcomes
  and stops against a real `UpdateLedger` over `updateLedgerFixture.ts`;
  the return point equals the model's (captured at the first audition,
  cleared by a later non-audition landing or stop), and `registryFor` uses
  it. Plus cases: control commits revise it, IPC shape.
- `historyAudition.fuzz.test.ts` (reusing `historyRecorderModel.ts`): random
  buffer runs, auditions of earlier nodes, Backs, restores and control
  edits; no `u` for a matching audition, a differing one parents on its
  node, head never moved by an audition, a restore branch survives one.
- `hostAudition.test.ts` (`sessionSim`): a guest's audition is heard by all
  at one bar with its mark and `by`; a scoped run during it merges over
  the baseline; Back replays the baseline; a joiner mid-audition derives
  the mark; the baseline never changes. `hostAuditionOrder.fuzz.test.ts`:
  random node, return and buffer runs from three senders; each committed
  source equals the model's.
- `pullSlot.fuzz.test.ts`: random slot lists for buffer and node; after a
  Pull the slot holds the node's text, every other slot and the text
  outside the edited span are unchanged, insertion follows the order rule;
  one undo restores the text. Cases: syntax-error refusal, Yjs-bound model
  in a session sends one update and takes the claim through the host's
  facet tracker.
- Renderer: `ScenePads.test.tsx` (order, lit, queued, reduced motion,
  digits and `0`, Shift, disabled pad, text fields keep digits),
  `AuditionChip.test.tsx`, `useAuditionActions.test.tsx`,
  `HistoryPanel.test.tsx` (play buttons), `HistoryPreview.test.tsx` (play
  button, Pull zones and claim titles), `usePatchRunner.audition.test.tsx`
  (an audition shows no UI and clears slot state; Back and a buffer run end
  it; a cancelled Back keeps it), `runPayload.test.ts`,
  `restoreNode.test.ts` unchanged and passing.
- `guide.test.ts` covers the new sections. Each new file runs under 2 s.

## Open questions (defaults chosen)

1. Pads live in a strip in the History panel, not a separate Perform tab;
   stage 5 can move them if the song pane wants one.
2. Pad order is scene name with numeric collation, not tag time.
3. While auditioning there are no controls; a node-scoped control surface
   (sliders that edit the audition, not the buffer) can come later.
4. Pull never removes a slot only the buffer has, and pulls no
   dependencies: each differing `const` slot has its own Pull.
5. Keyboard MIDI keeps the digit keys while it is on; pad digits work when
   it is off.
6. Back with nothing captured runs the buffer as Update Patch does.
7. Hosting while auditioning keeps the audition and its return point.
