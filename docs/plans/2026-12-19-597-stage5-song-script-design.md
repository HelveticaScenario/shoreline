# Issue #597 Stage 5: Song Scripts and Scoped Live Co-Editing

A patch `acid.sl` can have a song script, `acid.song.ts`, open in a pane
beside it. Its `arrange()` cues history scenes and nodes bar by bar for the
tracks the song owns, while everyone keeps editing and running every other
track. The script decides when and what plays. Main composes each cue's patch
from the live buffer and submits it as an ordinary fixed-source run with an
`atBar`, so the engine swaps it in on the bar.

## User-visible behaviour

- **Opening.** **Song: Open Song Script**, or the **Song** button in the
  History panel header or at the editor's top right, opens `<stem>.song.ts` beside
  the active patch, creating it from a template. An untitled patch has no
  song (the button says to save it first). Moving a patch in the app moves its
  song; opening a `.song.ts` opens its patch with the pane.
- **The pane** is a Monaco editor that shoreline-lsp checks against the song
  API. Its header holds **Play** (**Reload** while playing; Ctrl+Enter in the
  pane), **Stop** (Shift: next beat), the status, the current cue with its
  progress (`drop-a · bar 5 / 8`) and the background check's problems.
- **Playing** starts the song at the next bar; its first cue is a run of the
  patch, starting a stopped transport or switching patches as a run would.
  **Reload** re-evaluates the script without a gap: the old run's awaits are
  torn down, the new `arrange()` fast-forwards to the playhead, and the cue it
  reaches plays at the next bar if it differs from what plays. A script that
  does not compile leaves the old run playing.
- **Ownership.** The song owns the slots its `scope(...)` names; without one,
  the slots whose text differs between the cues the script can reach and the
  buffer as it plays at start. Every owned slot shows a one-line zone in the
  patch editor, `♪ Song plays drop-a`, and its sliders and buttons are dimmed:
  the buffer's text there is not what plays. Your runs leave owned slots
  alone, so running `vis` never undoes the song's `bass`.
- **Detaching.** Editing an owned slot and running it plays your version and
  detaches the slot: the song stops changing it and its zone reads
  `♪ Detached from the song · Re-attach`. Re-attach hands it back; the song's
  current cue plays in it at the next bar.
- **Stopping.** Stop plays the buffer's own version of every attached slot at
  the next bar (the song's return point) and ends ownership. When `arrange()`
  returns, or throws (the error and its line shown), the song **ends**: the
  last cue keeps playing and the song keeps its slots until Stop. Stopping the
  transport, running another patch, hosting or joining a session stops the
  song at once, playing nothing new.
- **Breakage never reaches audio.** A failing slot of a cue holds its last
  valid state; the rest lands. The background check shows the problem (an
  unknown scene, a broken shared `const`) before the playhead gets there.
- **Sessions.** The host runs the song; any peer can play, reload and stop it,
  and sees its state. The song shows in the claims UI as **Song**, holding a
  claim on each attached slot. Last editor owns, as for any claim: a peer who
  edits an owned slot takes its claim, and their run of it detaches it. The
  song's runs reach every peer at the same bar, like any run.
- **Drag and drop.** Dragging a History row or a scene pad into the pane
  inserts `await cue('<scene or node id>', { bars: 8 });` at the drop line, as
  one undo step. Inside `cue(...)`/`queue(...)` strings the pane completes
  scene names, each with its time and facet summary, and flags unknown refs.

## Song API

Declared in `song.d.ts`, generated from `SONG_API` (`FunctionDoc`s, beside
their docs, in `src/shared/song/songApi.ts`) and written into the LSP's session
folder with the other declarations. The Docs panel lists it on a **Song
scripts** page, which go to definition opens.

- `scope(...slots: string[]): void`, top level only: slot names as History
  facets show them (`bass`, `pad`, `$setTempo`).
- `export async function arrange(): Promise<void>`, required.
- `cue(ref: CueRef, { bars }: CueOptions): Promise<void>`: `ref` is a scene
  name, a node id, or a per-slot map `{ bass: 'drop-a', drums: 'intro' }`. A
  whole ref sets every attached slot to the node's text, removing slots the
  node lacks; a map sets only its keys. `bars` is positive and a whole
  number of beats.
- `queue(ref, { on: 'nextBar' | 'nextBeat' }): void`: plays `ref` from the
  next bar or beat of the song's time, after the cues before it (the jump
  carries the run's time), and ends the arrangement there; the song holds
  `ref` until Stop or Reload.
- `loopUntil(until: () => boolean, body: () => Promise<void>)`: `until` runs
  before each pass; a pass that cues nothing throws.
- `bar(): number`: the song bar the next cue starts at, from 0.

The script imports nothing; no timers, `require` or `process`.

## Timing

- **Song time** is in bars from the bar the song started on. `SongClock` reads
  the engine's bar position (solo: transport `bar + barPhase`; session:
  `sessionBar`), so it counts bars whatever the tempo and time signature.
  Tempo only moves wall-clock wakeups, re-planned on every tick (at most
  100 ms), so a tempo change delays a decision by one tick at most.
- **Lookahead.** Each `await cue` resolves once the playhead is within
  `EMIT_AHEAD` (2 bars) of the cue's end, so `arrange()` names the next cue
  two bars early. Main validates it on emission and submits it once the
  playhead is within `SUBMIT_AHEAD` (1 bar) of its start, never before the
  previous cue's start: a newer update supersedes a queued one of the same
  slot, so one cue waits in the engine at a time.
- **atBar.** A cue run carries `atBar = startBar + cue.at`. A target closer
  than the lead when submitted moves to the next whole bar; later cues keep
  their bars. The lead is a tenth of a bar, or in a session the host's start
  lead when that is longer (`leadMs`).
- **Engine (solo).** `at_bar` applies without a session clock too: the update
  fires on the first slot at which ROOT_CLOCK's bar position reaches it. A
  target already passed when the update reaches the audio thread becomes a
  plain next-beat update there. A quantized update without `at_bar` that
  supersedes one waiting for its bar takes that bar. Link quantisation and
  `SettledPatch::immediate` treat it as quantised; stop discards it.
- **Starting.** While the patch plays, song bar 0 is the next whole bar.
  From a stopped transport, or over another patch, the first cue is
  submitted without an `atBar`: it starts the transport, or switches buffer,
  which restarts it at bar 0, as any run does, and song bar 0 is the bar the
  transport starts or restarts on. Until then the song stands a bar before
  its start. The first cue is submitted even when none of its parts play,
  so the song starts.

## Data flow

1. **Run.** `SONG_START(patchPath, text)` (Reload too): `SongPlayer`
   compiles `text` with `compileForRuntime({ kind: 'song' })` (CommonJS),
   reads refs and scope with `songRefs`, and posts `run` (run id, code,
   position, beats per bar) to the conductor (`PendingRuns`). The new run
   replaces the old one, which is then aborted, once it caught up with the
   playhead (`started`); one that throws on the way is refused with its line
   and the old run plays on.
2. **Conductor** (`shoreline-song` utilityProcess): per run a fresh `node:vm`
   context with the song API, an `AbortController` whose abort rejects every
   pending await, and virtual time `t`. `cue` posts `cue` (`at`, `bars`, ref,
   line) and resolves when a `clock` message reports
   `position ≥ t + bars − EMIT_AHEAD`; fast-forward is the same rule with
   `position` far ahead. It also posts `scope`, `jump`, `ended`, `error` and
   `started`. Messages of an old run id are dropped both ways. A promise the
   script never awaited rejects quietly: each cue's is marked handled, and
   the process logs any other unhandled rejection rather than exit.
3. **Timeline** (`SongTimeline`, pure): the emitted cues in song bars; on each
   tick it answers which cue to submit and which is current; a `jump` comes
   after every cue before it. At a reload, cues starting closer than the
   lead are skipped, and the one playing at the next bar the reload can
   reach is submitted for that bar when its composition differs from what
   plays.
4. **Compose** (`composeCue`, pure): the base is the buffer as it plays,
   `latestBufferRun`'s source, which `registryFor` plans from too (the
   audition return point's while one holds), or the patch file's text while
   none of the patch plays. For each attached slot the cue sets, the node's slot text
   replaces the base's, is inserted (`slotSplice`, the Pull insertion rule) or
   removed. A slot whose node is missing or whose text has nowhere to go
   holds the base's text, and the rest of the cue plays. Node texts come
   from `HistoryAccess.source`, kept per run and read again on every
   history change.
5. **Submit (solo).** `executeDsl` with `source`, `sourceId`, `filePath`,
   `trigger: 'NextBar'`, `atBar` and `song: { runId, cue }`, in its own
   `PatchRuns` lane, so a song run never cancels a user's run or the reverse.
   A partial plan lands (broken slots hold); a refused one submits nothing and
   the cue shows its error. The renderer shows no run UI for it.
6. **Your runs** (solo): while the song plays its patch, `executeDsl` passes
   a buffer run through `SongOwnership.overlay`: each attached slot whose
   buffer text equals its reference (the buffer's text when the song took it)
   gets the song's latest text, `editorSource` keeping the buffer's; one whose
   text differs detaches, and the run plays it.
7. **Stop.** The return point is the buffer's committed text of each owned
   slot when the song took it (`SongReturn`, revised by live control edits
   with `withLiveControl`). Stop submits the base with those texts in the
   attached slots, as a fixed-source run at the next bar or beat, marked
   `song: { runId }` without a cue; history records it like a buffer run.
   A reload keeps the owned slots and adds those the new script owns.
8. **Validation** (`SongValidation`): on run, history change and every landed
   buffer run (debounced 500 ms), each distinct literal ref is composed and
   run through `validatePlaybackCandidate` over the base's slots, one at a
   time, cached by composed text, with the node texts the run plays; a newer
   check ends an older one. Missing refs, map keys that name no slot of the
   base or of their node, refused plans and slots that are `synced` in the
   base but not in the cue become `SongProblem { ref, line, message }`, as
   does a computed ref without `scope()`. A history change also reads every
   scene again, so a scene tagged or moved after Play plays, and a song
   without `scope()` owns the slots the changed scenes change from what
   plays.
9. **State.** `SongState` (status, patch, start bar, cue, owned and detached
   slots, problems, error) reaches the renderer on `SONG_ON_STATE`;
   the pane works out bar progress from its own transport poll. History
   records no update for a song run; your runs record what they play.

## Sessions

- The host's `HostSong` owns a second `SongPlayer`, sharing the app's
  conductor process (the conductor's messages reach every player, each
  dropping other runs'). Every peer's Play, Stop and Re-attach, the host's
  own included, go through `SessionManager.songControl` (`songControl`
  RPC from a guest; `songControlSchema` in `shared/song/songTypes.ts`): Play
  runs the song script as the host's `WorkspaceDocStore` holds it, where
  peers co-edit it like any file. The host broadcasts `songState` and sends
  it in the welcome; `SessionSnapshot.song` carries it, and each app's Main
  sends it to its window on `SONG_ON_STATE` with the patch path made its own.
- The session song counts bars on the host's session clock
  (`HostPlaybackController.getClock`), playing once the start lead passed;
  its base is the buffer's committed baseline (`returnSource`).
- A cue is a run of the patch from sender `SONG_PEER_ID` with play
  `{ kind: 'cue' }`, an internal `HostRunPlay` the RPC schema never accepts:
  a fixed source scoped to the attached slots (`targetSlotIds`), its `atBar`
  a floor for `scheduleRunClock`. The command carries `song`, which every
  peer's renderer runs with no run UI (`usePatchRunner.applySessionPlayback`).
- The song holds an `explicit` claim on each attached slot, claimed without
  takeover whenever its state changes, a cue lands or another run settles;
  other runs exclude it like any claim. The runner diffs the committed slots
  around each run of the buffer's text and `settleCommittedRun` reports
  those it changed (`onRunCommitted`): an attached one detaches, and its
  claim stays with the runner. A settled run of another patch ends the song.
  Re-attach re-claims with takeover.
- Joiners get the snapshot and the timeline's commands. A leaver's runs and
  claims go as before and the song plays on. Ending the session, stopping
  the transport, or removing or renaming the song's patch ends the song at
  once. A guest never runs a conductor.

## Modules

- Engine: `patch_submission.rs`, `slot_update_queue.rs`, `audio.rs`, and
  `swap_timing.rs`, which holds the swap scan and closing-gate notice
  (solo `at_bar` over ROOT_CLOCK bars); tests in `solo_at_bar_tests.rs`.
- `@shoreline/lang`: `song/songRefs.ts` (over `parseShoreline`, as the
  LSP's completions read the script: refs, literal or not, with spans;
  scope args; the `arrange` export; imports). `src/shared/slotSplice.ts`:
  `pullEdit`, moved from `pullSlot.ts`, and `removeSlotEdit`.
- `src/shared/song/`: `songTypes.ts` (`SongMark`, `SongState`, zod schemas,
  `SONG_PEER_ID`, `songControlSchema`), `songPaths.ts`, `songIpc.ts`, and
  `songApi.ts` (the `SONG_API` docs, with the pane); `src/preload/songApi.ts`.
- `src/song/` (`entry.ts`, `conductor.ts`, `protocol.ts`) built to
  `shoreline-song.mjs` by `vite.song.config.mts` and a forge entry.
- `src/shared/queuedTrigger.ts`: the trigger schema every IPC and session
  message parses.
- `src/main/utilityChild.ts`: fork, output drain, exit, restarts and liveness
  (pongs answered there),
  shared by `supervisor.ts` and `song/songSupervisor.ts`.
- `src/main/song/`: `songClock`, `songTimeline`, `composeCue`,
  `songOwnership`, `songReturn`, `songArrangement` (one run's cues, with the
  node texts they name read ahead), `songActive` (the player's host and the
  song that plays), `songSchedule` (ticks and cue submission), `songPending`
  (runs not yet caught up), `songScript` (start refusals and scope),
  `songSupervisor`, `songValidation`, `songPlayer`, `songIpc`, `songWiring`
  (so `app.ts` gains a few lines). Also `dsl/patchRuns.ts` (lanes),
  `updateLedger.ts` (`latestRun`), `committedSlots.ts` (`latestBufferRun`),
  `ipcTypes.ts` (`song`), `historyRecorder.ts` (skips song cues), and the
  song compile kind in `lsp/protocol.ts`, `runtimeCompiler.ts` and
  `transpileOptions.ts`.
- Session: `hostSong.ts`, `hostSongRpc.ts`; small changes to
  `hostPlaybackRunner`, `hostRunSource`, `hostRunScope`, `hostRunCommand`,
  `hostRunClock`, `hostSlotClaims`, `hostSession`, `hostRpc`,
  `protocolSchemas` (`songState`, the welcome's `song`, the command's
  `song`), `sessionManager`, `guestSession`, `guestControlHandler`. Main's
  `song/songSessionControls.ts` sends the window's song IPC to the session
  while one is connected.
- LSP `src/lsp/song/`: `songDocuments.ts` (song URIs bypass `DocumentStore`;
  overlays under `songs/`, whose `tsconfig.json` includes `../song.d.ts` and
  the overlays, no DSL declarations), `songHandlers.ts` (tsc's completion, hover,
  signature help and definition, the last mapped to the Docs page),
  `songCompletions.ts` (scene names in `cue`/`queue` strings and map values,
  slot names for map keys and `scope` args), `songDiagnostics.ts` (arrange,
  imports, `scope` placement; refs that are neither a scene nor a node id;
  the background check's problems on every cue of their ref, a computed
  ref's on its line); message `songContextUpdated` (`SongContext`: scenes
  with time and change summary, node ids, slot names, problems), kept per
  song script by `SongDocuments`, which matches URIs by their unescaped path.
- Main `song/songContext.ts` (`SongContexts`): builds each shown script's
  context from the window's history reader (the host's on a guest,
  `histories.shown()`) and the slots of the buffer as it plays, else the
  file; rebuilt on history change and each landed buffer run, problems on
  each song state change. The pane says it shows a script over IPC
  `SONG_SHOW`; the supervisor remembers each context until the pane closes
  (`updateSongContext` / `forgetSongContext`). `cueLabel` and `writtenCue`
  live in `shared/song/songCues.ts`, and `historyFormat.ts` in `shared/`,
  so the LSP labels cues and formats scenes as Main and the panel do.
- Renderer `src/renderer/song/`: `SongPane`, `SongTransport`, `songPaneStore`,
  `useSongFile`, `useSongState`, `songCommands`, `SongSlotZones`, `songDrop`
  (`CUE_DRAG_TYPE` data set by History rows and scene pads; a capture-phase
  drop on the pane's editor host inserts the cue as one undo step, before a
  line of code at its indentation or into a blank line, one step in before a
  closing brace, so Monaco's own drop never runs);
  `usePatchRunner.ts` (song branch), `SessionTrackClaims.tsx` ("Song"),
  `languageClient.ts` (song language), `src/renderer/docs/guide/song.mdx`, the
  Docs panel's Song page. Zones use `--palette-mauve`, detached `--text-secondary`.

## Invariants

- The conductor never touches the engine or files; every song change is a
  run through `executeDsl` or the host runner.
- At most one song run waits in the engine; a cue is submitted at most once.
- A slot the song does not own, or owns detached, plays only what users ran.
- Composition changes only attached slots; every other byte is the base's.
- After an abort no message of the old run has an effect.
- No audio-thread allocation; `at_bar` is a `Copy` field.

## Edge cases

- **Concurrency.** A structural user run while a cue waits lands with it (the
  engine holds whole updates behind queued ones); a cue whose slot route is
  blocked by a queued whole update lands with that update. Two peers pressing
  Play: request order; the second reloads.
- **Broken code.** Script syntax or type errors: diagnostics only; compile
  errors keep the old run. Runaway sync loops: the vm timeout, then liveness
  restarts the process and the song errors.
- **Renames.** A renamed scene or track turns into a problem before its cue;
  at its bar the slot holds. Moving the patch in the app moves a solo song
  with it; renaming it outside the app unpairs it.
- **Stop/restart.** Transport stop discards the queued cue; nothing returns.
  **Tempo changes** land with the cue that carries them; song bars hold.
- **Cancelled runs.** Cancel Queued drops the waiting cue; the song plays on
  from its next cue. A cue superseded by a run carrying it still sounds.

## What this deletes

- `pullEdit` and its helpers from `pullSlot.ts` (into `slotSplice.ts`).
- About 120 lines of process handling from `supervisor.ts`
  (into `utilityChild.ts`).

## Tests

- Rust: solo `at_bar` on its bar, on a beat, on the next beat once passed,
  for slot and whole updates; stop discards; alloc gate.
- `songTimeline.fuzz.test.ts` (fast-check, `SHORELINE_FUZZ_RUNS`/`SEED`):
  random cues, jumps, tempo and signature changes, tick jitter, compile
  delays, reloads and stops; each cue submitted once, never before the
  previous cue's start, `atBar` equal to a model's, nothing after an abort.
  `songClock.fuzz.test.ts`: wakeups within one tick across tempo changes.
- `conductor.test.ts` (in-process): abort rejects awaits, none left
  unhandled; `started`; whole beats; fast-forward emits
  what a live run emits; `loopUntil`, `queue`, `bar()`, a runaway pass.
- `composeCue.fuzz.test.ts`: other slots byte-identical, attached slots the
  node's or gone, maps set only their keys. `songOwnership.fuzz.test.ts`:
  random cues, edits, runs and re-attaches against a model; a slot detaches
  exactly when an edit of it runs.
- `songPlayer.test.ts` (fake synth, real `UpdateLedger`): start, overlay,
  stop return, transport stop, cancelled cue, reload without a gap;
  `songPlayerStarts.test.ts`: over another patch, a failing first cue,
  `queue` timing, a reload that throws, a reload just before a cue;
  `songReturn`, `songWiring`, `songSupervisor` and `utilityChild` tests;
  `songPlayerChecks.test.ts`: problems in the state, a scene tagged after
  Play, detaching. `songValidation.test.ts`: a missing scene, a broken
  shared `const` (the real slot executor), the cache, a newer check ending
  an older one, the debounce, computed refs.
- `hostSong.test.ts` (`hostSongSim` over `sessionSim`): Song in claims, guest
  RPCs, detaching by a guest's run and the claim moving, re-attach, Stop,
  joiner state, one bar for all; `hostSongOrder.fuzz.test.ts`: cues and
  runs from three peers, some sent across a bar, commit the model's
  sources. `songSessionControls.test.ts`, `hostRunClock.test.ts` (the
  `atBar` floor), `SessionTrackClaims.test.tsx` ("Song") and
  `usePatchRunner.audition.test.tsx` (a song command shows no run UI).
- `songRefs`, LSP `songDocuments`, `songCompletions` and `songDiagnostics`
  (real server), `songContext.test.ts` (a fast-check property: whatever
  order history reads answer in, only the last change pushes),
  `supervisorState.test.ts` (contexts replayed, forgotten ones not), renderer
  `SongPane`, `SongTransport`, `SongSlotZones`, `songDrop`, `ScenePads`
  (drag data), `guide.test.ts`. Each file runs under 2 s.

## Delivery

Four steps: engine `at_bar` and the solo song core in main; the pane,
transport, slot zones, LSP type checking and docs; sessions and background
validation; drag and drop (f) with scene completions (g), which can be cut.

## Open questions (defaults chosen)

1. Reload replays `arrange()` from the start, fast-forwarded; `bar()` is song
   time, so replays match.
2. `queue` ends the arrangement; resuming after a jump comes with MIDI.
3. Song runs add no history nodes.
4. Inferred scope counts the buffer at start, so a one-cue song owns what it
   changes; dynamic refs without `scope()` are a problem.
5. Only scene names and node ids are refs; labels are not unique.
6. Hosting or joining stops a solo song, and ending a session stops its
   song; neither carries over.
7. The song runs the pane's text, saved or not, as a patch run does.
8. Song state does not survive a restart of the app.
9. Changelog: one `New` entry for song scripts and co-editing, written with
   the pane (step 2), the first step a user can reach; one `New` for drag
   and drop and scene completions; no pending entry covers either, and the
   History entries stay as written.
