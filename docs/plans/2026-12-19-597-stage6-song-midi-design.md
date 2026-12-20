# Issue #597 Stage 6: MIDI Bindings for Song Scripts

A song script listens to MIDI controllers: a pad launches a scene at the next
bar, a note ends a loop of the arrangement, a knob drives anything the script
decides. Rust's MIDI input thread sees each event, keeps the ones the running
script listens to and stamps them with the engine's bar. Main hands them to the
conductor, and the conductor runs the script's handlers. Launches and loops
then become cues, which Main submits as in stage 5.

## User-visible behaviour

- **`midi.note(n, { channel?, device? })`**: `n` is a note number (0–127) or a
  name, `'c2'`, `'f#3'`, `'eb4'`, with `'c4'` = 60 and octave 4 when the
  name gives none, as the patch reads `$saw('c')`. `noteNameMidi`
  (`src/shared/dsl/noteNames.ts`) parses names for both `midi.note` and the
  DSL's `$note`, which keeps its own default octave, 3.
  `.onPress(fn)` calls `fn(velocity)` on note on, `.onRelease(fn)` calls `fn()`
  on note off (a note on of velocity 0 counts as one). Both return the note, so
  calls chain.
- **`midi.cc(n, { channel?, device? }).onChange(fn)`** calls `fn(value)` with
  the 7-bit value, 0–127, on every change of controller `n`.
- **Options.** `channel` is 1–16; leaving it out listens on every channel.
  `device` matches any input whose name contains it, ignoring case; leaving it
  out listens to every input plus the computer keyboard (`'Computer Keyboard'`).
  A script listening on a device opens that input, as a `$midiCV` naming it
  would, and closes it once no song or patch needs it.
- **`queue(ref, { on, bars? })` launches a scene, like a clip.** It plays from
  the next bar or beat after the press, or after the song's time when
  `arrange()` calls it. A launch claims its bar: an arrangement cue that starts
  on that bar yields to it. Without `bars` the launch plays until the
  arrangement's next cue starts; with `bars` it plays that long, and then the
  arrangement's current cue comes back. The arrangement keeps its own time and
  phrase grid underneath. A newer launch replaces an older one from its bar,
  newer by the moment it was made for (the press, or the song's time in
  `arrange()`), so the arrangement's own launch for bar 16 still plays after
  a press at bar 15 that launched a scene for bar 15¼. After `arrange()` returns, a launch with no `bars` holds until the next launch
  or Stop.
- **`loopUntil(until, body)`**, where `until` is a function or a
  `midi.note(...)`. A note ends the loop once it is pressed after the loop
  began: a press stamped from the loop's first bar on, so the first pass
  always plays. Each pass is decided **one bar before it would begin**, by
  the presses' stamps, so a press stamped at least a bar before the current
  pass ends lets the pass finish and then leaves the loop. A press inside
  that last bar ends the loop after the following pass. The decision is read
  `DECIDE_GRACE` (¼ bar) after its bar, so a guest's press stamped before the
  bar still counts when it arrives late. Passes always finish: phrases stay
  whole, and the cue after the loop lands on its bar.
- **Handlers** run off the audio path, and their timing comes from the press
  stamp. A handler that throws shows its error and line in the pane; the song
  plays on, and the handler stays bound. The error clears once every handler
  that threw has run cleanly again (`handlersRecovered`). A handler that runs for more than
  500 ms ends the run with an error, as a runaway `arrange()` does. `cue()` and
  `loopUntil()` belong to `arrange()`, so calling either in a handler throws.
- **`arrange()` returning** keeps the run listening: the last cue plays on,
  launches still work, and Stop or Reload ends them.
- **Reload** drops every listener of the old run (its `AbortController`) and
  registers the new run's. A launch that plays carries over into the new run
  with its remaining bars. A press that arrives while the reload is catching up
  goes to the old run, which plays on until the new one replaces it, and to
  the new run, whose bindings may not have reached Main yet, so whichever
  plays at the press's bar launches it. Main keeps every press the song heard
  (`Active.presses`) and hands them to the new run in `run`, so its loops
  catch up on the exits the song already took.
- **Sessions.** The host runs the song; anyone's controller drives it. Each
  guest's app listens for the bindings the host's song shares and forwards
  matching events to the host, which applies them at its own bar quantization.
  A guest's `device` option matches the guest's own inputs.

## Data flow

1. **Bindings out.** Each `onPress`/`onRelease`/`onChange`, and each
   `loopUntil` over a note, posts `listen { runId, bindings }` (the run's
   deduped `SongMidiBinding[]`) to Main. The run's `Arrangement` keeps it as
   `bindings` from the first `listen`, while the run is still catching up
   too, since a pending run's messages already reach its `Arrangement`. Once
   the run replaces the old one, `SongState.midi` lists them.
   `SongState.midi` is empty once the song stops, or once the run fails with an
   error.
2. **Filter in.** `SongMidiInput` (Main) follows `controls().state().midi`
   wherever `songWiring` sends a state. That covers the solo player, the host's
   song and, on a guest, the state the host shared. It calls
   `synth.setSongMidiBindings(bindings)`, deduped by JSON.
3. **Rust tap.** `MidiInputManager` owns a `SongTap`. Each input's midir
   callback, `push_keyboard` and the synthesized note-offs of a closing device
   call `SongTap::offer(device, bytes)` before the parse-buffer cap, so audio
   that isn't polling never silences the song. The tap decodes note on/off and
   CC first, so clock, active sensing and aftertouch return before any lock,
   then matches the bindings under a short mutex that `set_bindings` swaps
   them under. Each `TapBinding` keeps its device substring in lowercase; each
   connection lowercases its device name once, when it connects. A match is
   stamped from the playing engine's `TransportMeter` (atomics), using the
   session bar under a session clock and otherwise bar plus phase, as
   `engineBar` does. Every fresh engine hands the tap its meter when it is
   built (`streams::new_engine`), since a device change at another rate
   replaces the engine and its meter. While no engine runs (a guest with no
   output device) the event goes unstamped, `bar` left out, and the song's
   player stamps it with its clock's bar on arrival. The event then goes to the tap's sink,
   an `Arc` closure copied out of the lock before the call, around a weak,
   non-blocking N-API `ThreadsafeFunction` that
   `synth.listenSongMidi(callback)` registered once at startup. The tap never
   touches the audio thread. It allocates only on the MIDI thread, for the
   event it queues.
4. **Port wants.** `setSongMidiBindings` also sets the manager's song wants.
   Every port is wanted while a binding names no device (where
   `OPENS_EVERY_PORT`), plus each port whose name contains a binding's device.
   `try_reconnect` opens them, and `plan_prunes` never closes one the song
   wants. A port that is connected, not desired by the patch, not waiting on a
   deferred close and no longer wanted by the song closes at once, with its
   held notes released.
5. **To the song.** `SongMidiInput` gets `SongMidiEvent { kind: 'press' |
'release' | 'change', number, channel, value, device, bar }` and calls
   `controls().midi(event)`. On the solo player, `routeMidi` (songMidiRoute)
   drops it when no song plays or the song has no start bar yet. It posts
   `midi { runId, event, position: bar − startBar }` to the conductor for the
   active run when its `bindings` match, and for every run a reload started
   that still catches up (`PendingRuns.of`), whose bindings may not have
   reached Main yet; the conductor calls only the handlers that match. A
   press it posts joins `Active.presses`, which each reload's `run` message
   carries.
6. **Conductor.** `RunMidi` (per `SongRun`) matches the event against each
   handler with `bindingMatches` and queues it, inside an `AsyncLocalStorage`
   store `{ position }`, as a reaction of a promise of the context (`later`,
   which the song API returns beside `begin`); the run's flush then calls it
   under the sync timeout, as it runs a cue's continuation. Its rejection
   handler is an arrow of the context too, since a reaction queues in its
   function's realm. Electron's Node (24) carries the store through the
   context's own microtask queue and past `await`s. A `queue()` in that async chain, after an `await` too, posts
   `launch { ref, on, bars?, from: position }`; in `arrange()` `from` is the
   run's time, and a launch `arrange()` makes while `start` catches up with
   the playhead carries `replayed: true`. `RunMidi` keeps every press it gets,
   with the presses `run` brought, and `loopUntil` reads them by stamp: a
   note armed at the loop's first bar (`since`, the run's time) counts as
   pressed for a decision when a matching press is stamped from `since` to
   before the decision bar. A handler's success after it threw posts
   `handlersRecovered` once no handler is failing. Abort clears the handlers
   and signals.
7. **Main launches.** `Arrangement.take('launch')` sets `at` to the larger of
   the first bar (or beat) at or after `from` and the first one at least the
   lead past the playhead now, keeps its `grid` (1 for `nextBar`, the beats
   per bar for `nextBeat`) and calls `SongTimeline.launch`. While a reload's
   timeline is still catching up, a launch marked `replayed` keeps the first
   bar or beat at or after `from`, so the song it took over stays as it was;
   a handler's launch never is. `handlersRecovered` clears a handler's error
   unless the run failed. Errors of cues and launches are kept by item, since launch indices
   are Main's and only mark runs. Submission,
   composition, the `atBar` and the engine are stage 5's.

## Timeline rules (`SongTimeline`, `SongPlan`)

- `SongPlan` (`songPlan.ts`) is the model of what plays. Arrangement cues stay
  sequential. Launches are kept apart, each with `at`, `bars` (null = open)
  and `from`, ordered by `from`, then by arrival; a launch carried over a
  reload goes before the new run's launches made for the same moment.
- At bar `p` the **newest launch with `at ≤ p`** rules. With `bars` it plays
  while `p < at + bars`, hiding every cue that starts meanwhile. Without, it
  plays until a cue that starts after its `at`; a cue on its own bar yields.
  Otherwise, and once a launch with `bars` ends, the arrangement's cue at `p`
  plays (covering when it started earlier). A hidden cue is never submitted.
  Until the arrangement names the cue at a bar, what plays there is unknown,
  and nothing past it is submitted; `finish()` (`ended`, `error`) makes the
  last cue play on.
- Each change of what plays (`SongPlan.after`) is submitted once, in order:
  a cue once the playhead is within `SUBMIT_AHEAD` of it, a launch at once,
  and neither before the item submitted last starts, so one item waits in the
  engine at a time. A launch whose bar the playhead caught up with moves to
  its next bar or beat (its `grid`) at least the lead ahead: `SongPlan.reschedule`
  puts a moved copy in its place, so a launch another run's plan shares
  never changes. A cue that starts less than the lead after the item before
  keeps its bar while that is ahead, since no submission could meet the
  lead; the engine plays a bar it reaches late on its next beat. Bars within
  `SAME_BAR` of the lead count as reached.
- A launch that starts at or before the item that waits replaces it in the
  engine, so every decided item at or after the launch's bar is undecided and
  submitted again after the launch starts, as is a reload's covering
  submission when the launch starts on its bar.
- `current(position)` reports a launch as the cue that plays (`bars` null shows
  no progress), and an arrangement cue that comes back after a launch with its
  own start. At a reload the new timeline `carry`s `launchesFrom(position)`:
  the newest launch that started by then, which replaced every other that
  had, and every launch still to start, unchanged, since song bars carry over.
  A reload that finds an item still waiting in the engine for a bar ahead
  submits nothing before that bar.
- Bars within 1e-9 are the same bar: lengths add up in floating point.

## Modules

- **Rust** `crates/modular/src/midi/song_tap.rs`: `SongTap`, `TapBinding`,
  the `SongMidiEvent` N-API object, decode, match and stamp; tests in
  `song_tap_tests.rs`. `midi/mod.rs`: the tap and wants fields, the tap's
  three call sites and `close_ports`, shared by the deferred and the song
  closes. `midi/devices.rs`: `SongWants`, the song wants in
  `plan_reconnects`/`plan_prunes` and `plan_song_closes`.
  `midi/song_ports.rs`: `song_wants` and `MidiInputManager::set_song_bindings`
  (tests in `song_ports_tests.rs`). `streams.rs`: `new_engine` sets the tap's
  meter. `crates/modular/src/song_midi.rs`: a second `#[napi] impl
Synthesizer` with `listen_song_midi` and `set_song_midi_bindings`, which
  validates ranges and the binding count and wraps the callback as the tap's
  sink. `lib.rs` gains its `mod` line and exports the count as the napi
  constant `SONG_MIDI_MAX_BINDINGS`, which a TS test checks against the
  shared constant the conductor and renderer use.
- **Shared** `src/shared/song/songDocShape.ts`: `SongTypeDoc` and
  `songDocs`, which `songApi.ts` and `songMidiApi.ts` share without a cycle.
  `src/shared/song/songMidi.ts`: `songMidiBindingSchema` (zod, at
  most `SONG_MIDI_MAX_BINDINGS` = 128), `songMidiEventSchema`,
  `bindingMatches`, `midiNoteNumber`; the conductor's `bindingOf` checks
  `channel` and `device` with `songMidiBindingSchema`. Its fixture,
  `src/shared/song/__fixtures__/songMidiMatches.json`, is the match table both
  the Rust and the TS tests read. `songTypes.ts`: `SongState.midi`, a `midi`
  action in `songControlSchema` carrying an event and no path, `SongCue.bars`
  documented for launches. `songApi.ts`: `queue` and `loopUntil` docs.
  `songMidiApi.ts` (new): `SONG_MIDI_API` (`note`, `cc`, declared without
  the namespace, since `parseDeclaration` reads plain function names;
  `MIDI_NAMESPACE` names it) and `SONG_MIDI_TYPES` (`MidiNote`,
  `MidiControl`, `MidiOptions`, `NoteRef`). `songApi.ts` holds the one list
  of sections (`SONG_SECTIONS`), named functions (`NAMED_FUNCTIONS`, with
  `midi.note`'s prefix) and types (`ALL_SONG_TYPES`) that `SONG_NAMES`,
  `songDocsText`, `songDeclarations.ts` (inside `declare namespace midi`)
  and the Docs page's **MIDI** section all read.
- **Conductor** `src/song/`: `songApiSource.ts` (the `API_SOURCE`, moved out of
  `songRun.ts`, gaining `midi`, `later` and the `loopUntil` decision wait;
  `midi.note` objects map to their handles in a `WeakMap`, so `loopUntil`
  knows a note from a function), `songMidi.ts` (`RunMidi`: argument checks,
  handlers, armed note signals, `listen` posts, the handler context; a
  handler's error goes to `SongRun` as `handlerError`), `songRun.ts` (launch replaces jump; `ended` keeps the
  run open), `conductor.ts` (`midi`), `protocol.ts` (`midi`, `listen`,
  `launch`, `handlerError`, `handlersRecovered`, `run`'s `presses`;
  `DECIDE_AHEAD` = 1, `DECIDE_GRACE` = ¼).
- **Main** `src/main/song/`: `songMidiInput.ts` (the native listener, the filter
  and routing to `controls()`), `songMidiRoute.ts` (the player's `midi`),
  `songPlan.ts` (the model of what plays), `songTimeline.ts` (launches),
  `songArrangement.ts` (`launch`, `listen` into `bindings`,
  `handlerError`), `songPlayer.ts` (`midi`, `listening`; `overlay` delegates
  to `overlayRequest` in `songOverlay.ts` to stay under 400 lines), `songIpc.ts` (`SongControls.midi`), `songSessionControls.ts`
  (`midi` sends the `songControl` RPC, fire and forget: a controller's first
  change at once, then its latest value at most every 20 ms, per device,
  channel and number, and before a note every change still waiting, so the
  host hears them in order; on the host the same control reaches `HostSong`
  directly) and `songWiring.ts`.
- **Session**: `hostSongRpc.ts` (case `midi`, answered before the path
  cases since it carries none: `HostSong.midi`) and `hostSong.ts` (`midi`
  hands the event to its player, whose `routeMidi` drops events that match
  no binding of the run that plays, so a guest's press for a binding a
  reload dropped goes nowhere). A guest's tap stamps the session bar, the
  bar the host's song counts. `songMidiEventSchema` caps `device` at 256
  characters, since guests send it.
- **LSP** `songCompletions.ts`: input names inside a `device` string of
  `midi.note`/`midi.cc`, from the inputs the server already gets
  (`midiInputsChanged`), which `SongDocuments.midiInputs` holds; they need
  no song context.
- **Docs**: a **MIDI** section in `src/renderer/docs/guide/song.mdx`. The
  Song scripts Docs page lists `SONG_MIDI_API` and its types.

## Invariants

- No audio-thread work and no `Sampleable` access. The tap runs on midir's
  thread or the main thread (keyboard, closing), never in `process`.
- An event reaches the conductor only if it matches a binding of the run that
  plays, or a run still catching up may replace it. Once a run is aborted, or fails with an error, none of its handlers
  run again and Main drops its messages.
- A launch never moves the arrangement's grid: every arrangement cue's start
  stays `at` from `arrange()`.
- What the engine is told to play at any bar equals the model's: the latest
  launch or unhidden cue starting at or before it.
- Rust and TS match the shared fixture identically.

## Edge cases

- **Peers.** A joiner gets `song.midi` in the welcome. A guest that leaves, or
  a session that ends, publishes a stopped state, and the filter empties. A
  guest's event that arrives after its bar uses the next reachable one. A
  guest's events for a song that has since reloaded match the new bindings or
  are dropped.
- **Concurrency.** Two presses for the same bar: the later press wins. A
  launch with a queued arrangement cue: the cue is resubmitted after it. A
  press during a reload's catch-up goes to the old run and the new one.
- **Broken code.** A handler that throws: `handlerError`, and the run lives. A
  runaway handler: the run errors and the filter clears. Bad arguments
  (`midi.note(200)`, `channel: 0`, an unknown note name) throw at the call,
  with the line.
- **Renames.** Renaming a device, or plugging it in later: `try_reconnect`
  (every 2 s) opens it when a binding's substring matches. When a device is
  unplugged, its held notes are released through the tap, so `onRelease` fires.
- **Stop/restart.** Stopping the transport, Stop and `stopNow` empty the filter
  and close the ports that only the song wanted. Events before the song's first
  bar are dropped.
- **Tempo changes.** Positions are in bars, stamped by the engine, so a tempo
  change moves nothing; `nextBeat` counts the beats per bar at the launch.
- **Cancelled runs.** Cancel Queued drops a waiting launch like a cue, and the
  arrangement plays on from its next cue.

## What this deletes

- `jump`: the message, `SongTimeline.jump` and its `ended` freeze,
  `Arrangement`'s jump branch, and `SongRun.queue` closing the run.
- `host.ended` closing the run.
- `loopUntil`'s check two bars early; it now uses the same decision wait for
  both kinds of `until`.

## Tests

- `songMidi.test.ts` also checks that the zod binding and event types equal
  the native `SongMidiBinding` and `SongMidiEvent`.
- **Rust** `song_tap_tests.rs`: decoding (velocity-0 on, sysex and clock
  ignored); the fixture table; the bar stamp from a written `TransportMeter`
  (solo and session); a keyboard push reaching the tap while the parse buffer
  is full; synthesized note-offs; no sink, no work; no engine, no stamp.
  `devices` tests: the song
  wants open, keep and close ports.
- `songMidi.test.ts`: note names (a name without an octave matches the
  engine's `noteVoltages`), schemas, the binding cap against the engine's,
  and the fixture through `bindingMatches`. `songMidiMatch.fuzz.test.ts` (fast-check,
  `SHORELINE_FUZZ_RUNS`/`SEED`) checks random bindings and events against a
  reference matcher.
- `src/song/__tests__/songMidi.test.ts`: dispatch, `listen` dedupe,
  `handlerError`, runaway handler, `queue` after `await` in a handler
  quantizing from the press, `cue()` in a handler throwing, abort clearing
  everything, `ended` keeping handlers, `handlersRecovered`, a first pass
  after an early press, a late press stamped before the decision bar, and a
  reload's run leaving a loop the song left. `songLoopUntil.fuzz.test.ts`
  takes random pass lengths, presses with stamps up to the grace before
  their delivery, and clock jitter, and checks the exit pass against the
  one-bar decision model, also across a reload at a random tick.
- `songLaunch.fuzz.test.ts` takes random arrangements, launches (bar or beat,
  with or without `bars`), ticks, reloads and stops. It checks the engine
  model (newer update supersedes per bar) against the playing model, that each
  item is submitted on a boundary at least the lead ahead (a cue less than the
  lead after the one before on its own bar), that hidden cues are never
  submitted, and that the grid holds, with beats shorter than the lead too.
  Unit cases pin a beat launch shorter than the lead keeping the next cue on
  its bar, and a launch behind a waiting cue moving to its next reachable
  beat without changing the launch it was given.
- `songPlayerMidi.test.ts` (player harness) covers position conversion,
  dropping before start, the filter across start/reload/stop/error, a
  launch carried over a reload, a press during a reload's catch-up reaching
  both runs and playing, `run` carrying the song's presses, an unstamped
  event, and a handler error clearing. `songMidiInput.test.ts` covers the target per
  session role, filter dedupe, and guest CC coalescing; `songSessionControls.test.ts` checks that a note sends the changes waiting before it.
  `hostSongMidi.test.ts` (`hostSongSim`) checks that a guest's press lands at
  the host's bar, or the next reachable one when it arrives late, that
  bindings reach joiners and a guest's input follows them, and that unbound,
  stale-run and post-stop events are dropped. `hostSongMidi.fuzz.test.ts`
  sends presses from three peers with random latency: each launch lands at
  the larger of the first boundary after its press and the first one the
  lead past its arrival, and the newest press plays at the end.
  `songWiring.test.ts` checks that a guest's filter empties when it leaves.
- `songDeclarations`, `songCompletions` (device strings) and `guide.test.ts`.
  `e2e/songMidi.test.ts` plays a pad through keyboard MIDI mode and checks that
  the pane shows the launched scene. Every file runs in under 2 s.

## Open questions (defaults chosen)

1. The loop exit finishes the pass, decided a bar ahead. A cut at the next bar
   is not offered.
2. A launch without `bars` yields to the arrangement's next cue. There is no
   resume call, since the grid resumes by itself.
3. "Every enabled input" means every input plus the computer keyboard. On
   Windows a binding with no device hears only the inputs that are open, as
   `$midiCV` does there.
4. Handlers get the velocity or value only. Channel and device stay in the
   binding.
5. Every peer in a session, the host included, coalesces CC through the
   session controls; the host applies every event it gets.
6. The pane shows no MIDI activity; `SongState.midi` is for guests.
7. Real-device checks use the computer keyboard device in e2e, plus a manual
   IAC bus loop through any MIDI sender. The repo has no MIDI-out module or
   node MIDI package.
8. Changelog: edit the pending song entry (`queue` launches, no longer "jumps")
   and add one `New` entry for MIDI bindings, written in step 3.
