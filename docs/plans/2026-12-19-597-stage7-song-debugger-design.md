# Issue #597 Stage 7: Stepping Through a Song Script

The song pane becomes a debugger for the arrangement. The line that sounds is
lit with its bar progress, the next decided cue is marked, and the arrangement
can be held, stepped cue by cue, or started at the cursor's cue. Any cue line
previews its composed patch against what plays. Everything is a song control:
in a session the host does it and every peer sees the same lines.

## User-visible behaviour

- **Active line.** The line of the cue, launch or `queue` that sounds gets
  `--song-active-line` (a `--palette-mauve` wash) and, at its end, an inline
  `bar 5 / 8` (just `bar 5` for a launch without `bars`, `bar 5 / 8 · held`
  while held). A thin meter under the text fills across the bar from the
  transport poll. With `prefers-reduced-motion` it does not animate and only
  the bar text changes. The **next decided** item, the one Main has
  submitted or will submit next, gets a dashed `--song-next-marker`
  (`--palette-sky`) outline in the gutter and `next · bar 9`, the bar it
  starts on in its own clock, counted from 1. Lines follow edits made since
  the run began: a tracked decoration on each `cue`/`queue` line when the
  renderer first sees the run, a line whose text is deleted dropping its
  mark, and any other line moving with the nearest tracked line above it.
  `SongState.lines` names each `cue`/`queue` line of the run's script with a
  hash of its text (`src/shared/song/songLines.ts`), and the tracker aligns
  those to the model's text, so edits made before the renderer saw the run
  still map each line to where it is now.
- **Hold** (header button, `F6`): from the next bar (Shift: beat) the
  arrangement stops: its clock, `bar()` and every `loopUntil` decision stand
  still, and the cue that sounds when you press plays on. **Resume** (`F6`
  again) carries the arrangement on from where it stood at the next bar
  (Shift: beat). The cue finishes its remaining bars, and the rest moves back
  by the time held. MIDI launches keep working while held: a pad's
  `queue(...)` plays at its next bar or beat. A launch with `bars` gives way
  to the held cue when it ends. One without plays until Resume brings the
  next cue. A press during a hold counts for `loopUntil` at the bar the
  arrangement stands on. Pressing Hold or Resume again before its bar takes
  it back.
- **Step** (`F10`, Shift+`F10` at the next beat): the cue after the one that
  plays starts at the next bar, and the song holds on it. Stepping while held
  moves on cue by cue; a second Step before the first lands moves one cue
  further at the same bar. Step after the arrangement's last cue does
  nothing and says so. A `loopUntil` decides the pass a Step lands on when
  the Step is pressed, and that decision stands if the Step is taken back.
- **Run from Cursor** (`Ctrl+F10` in the pane, or the palette): the song
  plays the script as it is now from the cue, or the `queue` in `arrange()`,
  on the cursor's line, at the next bar, starting the song if it is stopped.
  Step before it lands holds on its landing cue. The run replays `arrange()`
  from the start in virtual time until it first reaches that line, as a reload
  catches up. In that replay every `loopUntil` over a note ends after one
  pass, and `loopUntil` with a function runs as written. A held song lands
  held on that cue. Launches of the run before are dropped. It is refused,
  with the old run playing on, when the line has no cue or queue, the script does not
  compile, it throws on the way, or it takes more than `SEEK_MAX_CUES`
  (10 000) cues to reach the line.
- **Preview a cue.** Each `cue(`/`queue(` line whose ref is literal has a
  gutter button, and the **Song: Preview Cue at Cursor** command does the same.
  The patch pane then shows that cue's composed patch read-only, diffed
  against what plays, in the History preview's overlay: `Cue drop-a · line
12 · Read-only · Esc returns to the buffer`, with the slots that would hold
  (missing scene, nowhere to go) listed. Nothing sounds or changes. A computed
  ref has no button. Esc or the close button hands the focus back to the
  song script.
- **Commands** (category Song): Hold Song, Resume Song, Step Song, Run Song
  from Cursor, Preview Cue at Cursor. The context keys `songPlaying` (the
  song is not stopped) and `songHeld` (`holding`: the arrangement stands
  still, or a waiting hold is about to stand it still) pick which `F6`
  command runs; `Shift+F6` and `Shift+F10` pass `{ trigger: 'NextBeat' }` as
  args, and a user's `keybindings.json` can do the same. Hold, Resume and Step are
  registered wherever the focus is, like Stop, and act on the song that
  plays; Run from Cursor and Preview Cue at Cursor need the song editor, so
  the pane registers them and `Control+F10` takes `songEditorFocus`. Every
  key falls through when its `when` is false, so `Shift+F10` opens the
  editor's context menu while no song plays.
- **Header.** Hold reads Resume while `holding` (pressed, mauve) and the
  status reads `Held`. Step is disabled once `arrange()` has returned or thrown and
  `next` is null. A refused Step, Run from Cursor or Play shows under the
  header, from one store (`songRefusal.ts`) the global commands write too;
  a refused Hold or Resume, and a control whose IPC fails, show there
  as well.

## Two clocks

- **Song time** (unchanged) is engine bars since the song's start: launches,
  `atBar`, the playhead.
- **Arrangement time** is what the script sees: cue `at`s, `bar()`, press
  stamps for `loopUntil`. `SongTimeMap` (`src/main/song/songTimeMap.ts`,
  pure) maps song to arrangement bars as breakpoints `{ song, arranged, rate:
0 | 1, holds?: 'before' | 'at' }`, nondecreasing and allowed to jump
  forward. A fresh song is `{ 0, 0, 1 }`. Hold adds `{ h, arranged(h), 0,
'before' }`, Resume `{ r, arranged(r), 1 }`, Step `{ r, end of the cue
playing at r, 0, 'at' }`, and Run from Cursor starts a new map `{ r,
a_target, 1 }` (rate 0 when held) that **begins** there: nothing of the
  arrangement plays before its first breakpoint, and a launch `arrange()`
  made for an arrangement bar before it never plays. A control replaces every breakpoint
  still ahead of the playhead and the lead (`control(position + lead,
…)`; one under the lead is already submitted), so at most one waits.
  The first breakpoint stays for good, and a control asked for before it
  applies from it (`songDebug` asks at that bar, so a Hold or Step before
  the song's first bar, or before a Run from Cursor lands, applies there).
  `control` returns the song bar the map changed from, the earlier of the
  replaced breakpoint and the new one, and that bar is what the player
  replans from. A hold where the arrangement already stands still changes
  nothing, so holding after a Step keeps its landing cue. A hold where
  nothing of the arrangement plays just before its bar (before the first
  cue, or at a Run from Cursor's landing) holds `'at'` the first cue's
  start. A Step's
  landing is the end of the cue the map plays at `r`, the waiting
  breakpoint included, so a second Step moves one cue further. A Step
  whose landing cue the run has not named yet (two Steps within a tick)
  is refused with "step again". Each run owns its map (`Arrangement.time`);
  a reload's run takes a copy (`SongTimeMap.carry`), and its conductor
  starts where the replaced run's stood (`new Arrangement(…, reloads)`),
  so a loop decided under a hold is not decided again later.
- **What plays** at song bar `s` (`SongPlan.at`) is unchanged for launches.
  Otherwise, in a held segment it is the cue playing just before its
  `arranged` (`'before'`, the cue you pressed Hold under) or the one starting
  there (`'at'`, a Step's landing). In a running segment it is the cue at
  `arranged(s)`, so a cue that starts where a hold froze starts at Resume. A
  cue a Step jumps over never plays. `SongPlan.after` takes its change bars
  from cue starts mapped through running segments, plus segment starts and
  launch bars. While a hold is open, every song bar after it is known.
  `replan(bar)` keeps the decided items the new plan still plays as
  decided, and makes no `replacing` submission when the item it would
  resubmit itself still waits to start.
- **The conductor's playhead** is `max(last sent, arranged(now + k) − k)`
  over `k` in `EMIT_AHEAD` and `DECIDE_AHEAD − DECIDE_GRACE`, which equals
  `arranged(now)` at rate 1. Under a pending Step it names the landing cue
  two bars ahead and decides it three quarters of a bar ahead when it
  starts a `loopUntil` pass (a playhead two bars short would never decide
  that pass while held), and under a hold it stands still. MIDI positions
  sent to the conductor are arrangement bars (`Arrangement.stamp`: the bar
  through the map, never earlier than `last sent − DECIDE_GRACE`, so a
  press after the conductor decided a pass counts toward the next), and
  each press also carries its song bar. A launch is placed in song time: at its
  press's song bar, or for one `arrange()` made at `from` where arrangement
  time reaches `from` while moving (`SongTimeMap.placed`; a `'before'`
  hold stands short of its bar). While a hold is open such a launch waits
  until Resume or Step places it. `Launch.from` is the song bar it was
  placed at and `Launch.moment` the arrangement bar `arrange()` made it
  for. When the map changes from a bar, every `arrange()` launch placed
  there or later is taken out and placed again (`LaunchPlacer.retime` in
  `songLaunches.ts`), so the run plays what a run replayed under the new
  map plays.
- **Progress** is in the item's own clock: arrangement bars for a cue,
  `arranged(now) − cue.at`, and song bars for a launch. `SongState.time` has
  the segment in force and the one waiting, so every peer works progress out
  from its own transport poll.

## Data flow

1. **Controls.** `SongControls` gains `hold(path, trigger)`, `resume(path,
trigger)`, `step(path, trigger)` and `seek(path, text, line)`. They arrive
   as IPC `SONG_HOLD`, `SONG_RESUME`, `SONG_STEP` and `SONG_SEEK`, and in a
   session as `songControl` actions `hold`, `resume`, `step` and `seek`. A
   `seek` carries `seen`, the presser's state vector, as `run` does, and the
   host plays the script as its shared doc holds it.
2. **Player.** `songDebug.ts` holds the operations on `Active`, serialized
   with Start/Stop through the player's `serial`. Each one computes its bar
   (`nextWholeBar` or `nextBeat` past the lead), changes the run's map, calls
   `Arrangement.retime(changed)` (launches placed again, then
   `SongTimeline.replan`), publishes and ticks. `replan` is the rule
   launches already use, generalized: every decided item planned at or after
   the bar is undecided. When something waits in the engine for that bar or
   later and the new plan plays an already decided item there, the next
   `due` returns a `replacing` `DueCue`. That resubmits the source the item
   was last submitted with (`Decided.source`, every attached slot), so the
   waiting cue is superseded slot by slot, even when the ref is a map.
3. **Seek.** `seek` is a reload: the `run` message gains `seek: { line }`.
   `songSeek.ts` (conductor) moves the run's playhead from waiter to waiter
   until a cue, or an `arrange()` `queue`, on `line` is emitted, then answers `started { at }` with that
   cue's `at`, or `error` with a reason. Main builds the run's map from it
   (`Arrangement.land`: `SongTimeMap.restart` at `r`, the next bar after
   `started`, held when the old map stands still at `r`; the launches the
   seek made are placed again, those before the landing dropping out),
   replaces the old run as a reload does without carrying launches or the
   conductor's playhead, and the run's first item is submitted for `r`.
   The new run's `presses` start empty. MIDI that arrives while the seek is
   pending is kept (`PendingRuns.defer`) and heard by the new run once it
   lands (`hearLanded`), stamped through its map. A reload of a run that
   began with a seek sends `run.landed`, the arrangement bar it landed on,
   so the conductor replays its note loops up to there as the seek did
   (one pass each), and agrees with the run it replaces. Step before the
   landing holds `'at'` the landing cue. A seek of a stopped song starts it
   there. A guest's seek carries the guest's `SongLines`; the host aligns
   them to its own doc (`alignLines`) to find the line, and refuses when
   that line changed on the host meanwhile.
4. **Reload.** The new `Arrangement` takes the old map (`time.carry`); the
   held segment names its cue by rule (`'before'`, `'at'`), not by object, so
   it holds the new run's cue at the same arrangement bar.
5. **State.** `SongState` gains `runId`, `time: { now, next }` (the
   breakpoint in force, or the first before any is, and the one after it;
   both null while stopped), `held` (the arrangement stands still now) and
   `next: SongCue | null`, the next decided item. `cue.at` is in the item's
   own clock and `cue.launch` says which. The player also wakes at the next
   breakpoint, so the state is published as the arrangement starts or
   stops standing still. Hold, Resume and Step take a `QueuedTrigger`:
   `NextBar` applies at the next bar, `NextBeat` (and `Immediate`) at the
   next beat. Each resolves to a refusal or null.
6. **Preview.** IPC `SONG_PREVIEW(patchPath, ref, text)`, `text` being the
   song script as the pane holds it (which a guest's host does not have
   when the guest edits it) → `songPreview.ts` (Main):
   the base is `baseOf` while the song plays the patch, otherwise the buffer
   as it plays or the file. The attached slots are the song's when it plays
   this patch, otherwise `scopeOf` the script. Node texts come from the
   window's shown history (the host's on a guest). The answer is `{ text,
against, failures }`; nothing runs. The renderer opens it in the
   preview store, which keeps the cue's ref and script and asks again
   (`refreshCuePreview`) when the song moves on to another run or cue.

## Modules

- **Conductor** `src/song/`: `protocol.ts` (`run.seek`, `started.at`,
  `midi.song`, `launch.pressed`, `SEEK_MAX_CUES`), `songSeek.ts` (new),
  `songMidi.ts` (the handler store keeps the song bar beside the position),
  `songRun.ts` (calls `songSeek`, posts `pressed`; under 400 lines, its
  argument checks in `songArgs.ts`).
- **Main** `src/main/song/`: `songTimeMap.ts` (new), `songPlan.ts` (cues
  through the map), `songTimeline.ts` (`replan`, `replacing`, `upcoming`,
  `Decided.source`, `withdraw`), `songDue.ts` (its item types),
  `songGrid.ts` (`nextWholeBar`, `nextBeat`, `startOf`, the lead),
  `songLaunches.ts` (`launchBar`, `LaunchPlacer`: placing launches in song
  time, waiting under a hold, `retime`), `songArrangement.ts` (the run's
  map, the conductor playhead it sent, `retime`, `cueAt` in both clocks), `songDebug.ts` (new: hold, resume, step, seek), `songPreview.ts` (new),
  `songActive.ts` (`presses` with both stamps), `songSchedule.ts`
  (`readPlayhead`, the `PlayheadReading` through the map, `replacing`),
  `songMidiRoute.ts` (arrangement positions, `hearLanded`), `songPending.ts`
  (MIDI deferred under a pending seek), `songPlayer.ts`
  (delegates to `songDebug`; `reattach` lives in `songReattach.ts`), `songIpc.ts`, `songSessionControls.ts`, `songWiring.ts`
  (`SONG_PREVIEW`).
- **Shared**: `songTypes.ts` (the state fields, the four actions),
  `songLines.ts` (`songLines`, `alignLines`),
  `songIpc.ts` (channels), `src/preload/songApi.ts`.
- **Session**: `hostSong.ts` (`stepping`: the four controls),
  `hostSongRpc.ts` (`seek` waits on `seen` like `run` and maps the guest's
  line through `alignLines`), `guestSongControl.ts` (`seek` carries `seen`).
- **Renderer**: `history/ReadOnlyDiffOverlay.tsx` (new: the read-only
  editor, diff decorations against the live buffer or a given text, Esc and
  close, banner and action slots, an attachment such as Pull zones shown
  with each diff, and `useShownModel`, which closes the preview when the
  patch editor shows another buffer; its styles in
  `ReadOnlyDiffOverlay.css`) is taken out of `HistoryPreview.tsx`, which
  keeps Pull zones, Audition and Restore. `App.tsx` mounts
  `SongCuePreview` beside `HistoryPreview`; each shows its kind of the one
  preview.
  `history/historyPreviewStore.ts` becomes `patchPreviewStore.ts`, one
  preview at a time, `{ kind: 'node' | 'cue' }`. `song/SongCuePreview.tsx`
  (new) is the cue banner. `song/songLineMarks.ts` (new: active line, next
  marker, gutter preview buttons, the progress widget updated outside React
  from `subscribeTransport`) and `song/songLineTracker.ts` (new: tracked
  decorations on the run's cue lines, keyed by `runId`, mapping state lines
  to the model's lines after edits). `song/songProgress.ts` (both clocks,
  held). The colours are CSS-only tokens, `--song-active-line` and
  `--song-next-marker` in `tokens.css`: the decorations are styled by class,
  and their overview-ruler marks use the `palette` hues `tokens.ts` already
  has. The meter is a content widget one line tall at the line's first
  column, its fill along its bottom. `song/SongTransport.tsx` (Hold/Resume, Step), `song/songCommands.ts`
  (`SONG_DEBUG_COMMANDS`, `triggerOfArgs`), `song/songDebugControls.ts`
  (Hold, Resume and Step, their commands and the context keys, mounted by
  `useSong`), `song/songRefusal.ts`, `keybindings/defaultKeymap.ts`,
  `contextKeyInfo.ts`, `SongPane.css`.
- **Docs**: a **Debugging a song** section in `docs/guide/song.mdx`, and a
  Debugging section on the Song scripts page (`SongDocs.tsx`) listing each
  command, its keys and what it does, from `SONG_DEBUG_COMMANDS` in
  `songCommands.ts`, the list the palette registers too.
- **Engine**: none. The engine plays `atBar` runs as before; the arrangement's
  clock is scheduling, not signal.

## Invariants

- Arrangement time never runs backwards, and neither does the conductor's
  playhead. Only Run from Cursor, a new run, starts a new map.
- A launch's bar is in song time and never moves for a hold or a step.
- What the engine is told to play at every bar equals `SongPlan.at` through
  the map, holds and launches included, and one song item waits at a time.
- A hold submits nothing unless an item waits in the engine past its bar.
- Replaying the same script, presses and map gives the same cues at the same
  song bars: reload, Run from Cursor and joiners agree.
- Every peer's active line and progress come from `SongState` and its own
  session-bar poll, never a local clock.

## Edge cases

- **Peers.** Joiners get `time`, `held` and `next` in the welcome. Two peers
  pressing Hold and Step for one bar: request order, and the last wins. A
  leaver's pending Step still lands. A guest's Run from Cursor names its line
  in its own text, which the host plays once its doc holds that guest's
  edits.
- **Concurrency.** A control during a reload's catch-up waits behind it
  (`serial`). A control at a bar a launch claims: the launch plays and the
  hold applies under it. Hold then Resume before the hold's bar: no
  breakpoint, nothing submitted.
- **Broken code.** A script that throws while held: the error shows and the
  last item plays on, held. A seek that hits a throw, a runaway pass or the
  cap is refused and the old run plays on.
- **Renames.** A scene renamed after its cue was decided holds its slot as in
  stage 5. A preview of a missing ref lists it among the failures. The
  song's patch moving moves the preview's path with it.
- **Stop/restart.** Stop and transport stop drop the map. Play starts
  unheld. Reload keeps the map, held or not.
- **Tempo changes.** Breakpoints are in bars, so tempo moves only wakeups. A
  time signature change applies to beat steps from the next press.
- **Cancelled runs.** Cancel Queued drops a waiting replacement or landing
  like any cue. The plan carries on, and a held cue keeps sounding since
  nothing replaced it.

## What this deletes

- `SongTimeline.launch`'s own undeciding filter, now `replan`.
- `Decided.at` and the `resumes` start shift used for progress: progress
  reads the cue's arrangement `at`.
- About 120 lines of `HistoryPreview.tsx` (into `ReadOnlyDiffOverlay`).

## Tests

- `songTimeMap.fuzz.test.ts` (fast-check, `SHORELINE_FUZZ_RUNS`/`SEED`):
  random holds, resumes and steps at bar and beat bars. Checks monotonicity,
  `arranged` and the placement of cues and launches against a bar-by-bar
  reference walk, and that replacing pending breakpoints equals pressing only
  the last control.
- `songDebug.fuzz.test.ts` (player harness, fake clock): random
  arrangements, launches from MIDI during holds, holds, resumes, steps,
  reloads while held, tempo and signature changes, tick jitter and Cancel
  Queued. Checks that the engine model matches `SongPlan.at` through the map
  at every bar, that one item waits at a time, that nothing is submitted
  under the lead, that a held cue never changes, and that a reload while held
  holds the same cue.
- `songDebug.test.ts`: Hold in a cue's last bar keeps it; Hold supersedes a
  waiting map-ref cue; Step reveals an unnamed cue in time; a double Step;
  Step after the end; a press during a hold exiting a loop at the right
  pass; Resume before the hold's bar.
- `songSeek.test.ts` (conductor harness): reaching a line through cues,
  loops and note loops (one pass), the cap, a throw on the way, a line with
  no cue, and the same cue `at` as a live run reaching it.
  `songPlayerSeek.test.ts`: Run from Cursor stopped, playing and held; a
  refusal leaves the old run playing.
- `songPreview.test.ts`: composition against `baseOf` with the song's
  attached slots or the script's scope, failures, the guest history.
- `hostSongDebug.test.ts` (`hostSongSim`): a guest's Hold, Step and seek
  reach the host and every peer's state; a seek waits for `seen`; a joiner
  sees a held song. `hostSongDebug.fuzz.test.ts`: controls from three peers
  with random latency end in the state the last control asks for.
- Renderer: `songProgress`, `songLineTracker` (edits above and inside cue
  lines), `songLineMarks` (decorations, reduced motion), `ReadOnlyDiffOverlay`
  (Esc returns focus), `patchPreviewStore` (only the newest open shows),
  `SongTransport` (buttons by state), keymap `when` clauses, `guide.test.ts`.
  `e2e/songDebug.test.ts`: Hold, Step and Run from Cursor move the lit line.
  Each file runs under 2 s.

## Open questions (defaults chosen)

1. MIDI launches work during a hold; holding them too is not offered.
2. Step lands held, like a debugger step; Resume plays on.
3. Run from Cursor keeps a hold and drops the old run's launches and presses.
   Note loops end after one pass while seeking.
4. Hold, Resume and Step all take Shift for the next beat, as Stop does.
5. Preview composes over what plays, not the cue's future base, and runs no
   validation; the background check already reports problems.
6. Keys follow VS Code's debugger (`F6`, `F10`, `Ctrl+F10`), rebindable
   through `keybindings.json`.
7. Changelog: one `New` entry for the debugger. No pending entry covers
   holding or stepping, and the song entries stay as written.
