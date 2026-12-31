# Audio engine architecture

The engine turns a patch graph from the main process into sound. It checks the
graph, builds its modules, swaps the finished patch into the one that is
playing, and renders every sample. It also owns the transport clock, the audio
devices, MIDI input, recording, meters and scopes.

**Covers:** `crates/modular/src/`

## Two sides

`Synthesizer` in `src/lib.rs` is what main calls, through N-API. Behind it,
`src/audio.rs` has two halves:

- `AudioState` is the **main side**. It builds patches, sends commands and reads
  meters. Its slow parts run on worker threads.
- `Engine` is the **audio side**. The output device's callback owns it, and it
  owns the playing patch.

```
main side ── commands ──────────────────────────────────> audio callback
          <─ garbage, errors ────────────────────────────
          <─ meters, scopes, module states (shared) ─────
```

The queues are lock-free and of fixed size (`src/commands.rs`):

- **Commands** carry finished things: a patch update, one rebuilt module, start,
  stop, a clock.
- **Garbage** carries back whatever the callback has replaced. Main frees it
  before building an update and on a timer.
- **Errors** are logged.

What the interface polls sits behind locks the two sides share. The callback
tries a lock and moves on if it is taken.

## An update, from graph to sound

1. **Stamp.** Main takes a number, the _stamp_, when it reads the patch's text.
   Control moves take numbers from the same counter.
2. **Submit.** The graph takes on every control move and mixer click made after
   its stamp (`src/patch_submission.rs`).
3. **Prepare.** A worker validates the graph (`src/validation/`) and builds
   every module, meter and scope buffer (`src/prepared_patch.rs`). The result is
   _staged_: held ready, with the playing patch untouched (`src/staged_patch.rs`).
4. **Commit.** Main sends the staged patch, with when it should land, and then
   the control moves made while it was staged (`src/edit_replay.rs`). If
   another staged patch took its place, main builds this one again itself.
5. **Wait.** The callback holds one waiting update. Unless it plays at once, the
   callback scans the clock sample by sample for the next bar or beat, or for the
   position a session gave. Tracks the update mutes fade first, to land shut on
   the swap (`src/track_gates.rs`).
6. **Swap.** Each new module takes over the running state of the one it
   replaces, found by id or through the update's renames. The cables are
   connected and the patches change places, tempo and meters with them. Any
   jump left in the output is smoothed out.
7. **Return.** The old patch rides back in the emptied update.

An update that arrives while another waits replaces it and plays at once,
unless a session gave it a position. Stop discards the waiting update. An update
sent while stopped clears the old patch first.

## Control moves

A slider or a mixer click needs no run. Main rebuilds just the modules it changes
(`src/param_edits.rs`), and the callback swaps them in with their state.

`src/patch_edits.rs` keeps the parameters of the patches a move can still reach:
the playing one and the waiting one. Each gets its own rebuilt module. A waiting
patch from another buffer takes no moves. Only an update can connect a cable.

**The tempo** is a parameter of the clock module, so its edit keeps the place in the
bar. A `SetTempo` command follows the rebuilt clock, for what holds the tempo outside
the patch: the meter, Link, and what a waiting patch gives them once it plays. In a
session both leave the tempo to the session clock.

**Mute and solo** work the same way. `src/mixer_gates.rs` decides from all the
strips which are heard, and `src/mixer_mute_solo.rs` rebuilds the modules that
hold their gates open or shut. It also answers for an update's mixer, edits
included, from its commit until it is replaced, cancelled or stopped, so main can
show one that still waits for its first bar.

The mixers still show a stopped patch, so its strips are kept until another patch
takes over, also when a change of device or setting starts a fresh engine. A click
on one answers which would then be heard or shown. It rebuilds nothing, and no later
update takes it on, since the code already has it. Main asks for that patch by update
id, so another one never answers.

**Video tracks** are strips too, but hold no module: `src/video_mixer.rs` decides
which of them show, and the callback never hears of it. Sound and pictures solo
apart, and so do the tracks of each picture, which has a number from 0 to 15. In
groups a solo works on pictures as it does on sound, within one picture. A track that
shows is seen only if the groups around it show too. The module also decides whose
name still gives a picture to the tracks that read it: a mute empties the name, but
another track's solo only hides the layer. A strip's blend and its levels, such as
its opacity, live in the spec as the patch writes them, and so does the opacity of
the whole screen. The renderer holds each in its range. A level that a signal or a
slider sets is left out, since only the renderer reads its value. Both kinds share
one log of clicks, so a track that turns from sound into a picture keeps its mute. A
click answers with the pictures of the playing patch and of the waiting one, each
worked out from its own strips, for the renderer to show with the update they belong
to.

A move of a track's blend or levels, or of the main opacity, changes only the spec
(`src/video_mixer_edits.rs`). It goes to the playing patch and the waiting one, and
is refused when the playing one lacks the control or a signal sets it. The log keeps
one entry for each control, so a long drag leaves only where it ended. An update that
was compiling takes on the entries newer than its stamp, and main reads the result
back by update id to set the panel and the renderer.

## One callback

1. Deliver MIDI, then carry out the waiting commands.
2. Read the clock that leads, and release a start that was waiting for its bar.
3. Render in **blocks**. Every module advances, producers before the modules
   that read them, whether or not it is heard. A swap can fall inside a block.
4. Write the output, scaled and clipped, and feed the recorder.
5. Feed the scopes and meters, then publish the transport and module states.

`src/graph_analysis.rs` works out the order. It also finds feedback loops, whose
modules render one sample at a time so that the loop's delay is one sample. The
clock renders this way too, so a swap can find the exact sample of a beat.
Other modules render a stretch of the block at once.

While stopped, the patch is frozen after a short fade. If the callback panics,
it plays silence until main asks for a fresh engine.

## The clock

The clock is a module in the patch, and it runs by itself unless something
outside leads it:

- **Ableton Link** (`src/link.rs`) gives tempo and the position in the bar. Its
  parts are made and dropped on the main side, as neither is safe in a callback.
- **The session clock** (`src/session_clock.rs`) turns the time of day into a
  position in the session's bar count. It corrects small drift by running
  slightly fast or slow, and jumps only when far off.

Its bar, beat and PPQ triggers come from the same position it gives sequencers,
so a trigger and a pattern step on one beat land on one sample.

An update from another buffer restarts the transport. Under Link, which keeps its
place in the bar, only the bar count starts over. In a session the transport
restarts where the host's timeline does, whichever buffer each peer was playing.

Setting the session clock turns Link off. Alongside other Link apps, playback
starts at a bar line; in a session, at the bar the host gave.
[Sessions](../../src/main/session/ARCHITECTURE.md) covers how peers agree on that
clock.

## Meters, scopes and recording

The callback measures the meters' levels itself. For a scope it only stores
samples and finds triggers; main copies the new samples and works out what to
draw without holding the lock (`src/scope_buffer/`). When the lock is taken, the
callback keeps one block aside to add later, and a swap plays without waiting for
its new scopes (`src/scope_swap.rs`) or meters.

Recording takes the first output channel. A writer thread saves what the
callback leaves in a ring buffer (`src/recording.rs`). A full ring drops samples.

## MIDI

Each open device adds its messages to a shared list, which the callback takes
whole and sorts by time (`src/midi/mod.rs`). Devices the patch needs open when
it is committed. Ones it drops close only after it has swapped in, so the
playing patch keeps hearing them.

## Devices

`src/streams.rs` opens the audio streams, and `src/stream_resolve.rs` picks the
settings a device allows. The engine outlives its stream: at the same sample
rate and buffer size it moves to the new stream with its patch, playback and
recording. Otherwise a fresh engine starts, stopped and empty, and a recording
in progress ends.

Main polls `src/device_poll.rs`, which follows the system's default output and
reopens a stream that stopped (`src/stream_health.rs`). If a chosen device goes
away, the engine waits, frozen, for it to return.

## Rules

- **Nothing in the callback allocates or frees.** Either can take long enough to
  cause a click. Storage arrives with the command, and what it displaces leaves
  through the garbage queue.
- **Never add a lock the callback waits for.** Main could be holding it. Try
  the lock, and carry on without it.
- **Only the callback touches a playing patch.** Modules point straight into each
  other's memory, so any change to the patch must reconnect the cables and
  rebuild the processing order.
- **Copy state, then connect, then swap.** Connecting reads the memory that the
  state brings along.
- **Nothing renders past a possible swap.** State handed over must stand exactly
  at the swap, or the new patch skips ahead.
- **A rebuilt module goes only into the patch it was built for.** Its channels
  may not fit another.
