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

**Mute and solo** work the same way. `src/mixer_gates.rs` decides from all the
strips which are heard, and `src/mixer_mute_solo.rs` rebuilds the modules that
hold their gates open or shut.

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
playing patch keeps hearing them. A device that closes or is unplugged lets go
of the notes, pedal, wheels and pressure it holds (`src/midi/held.rs`). Modules
hear that apart from a control moved to rest by hand: a wheel, bend or pressure
returns to rest only if the device that went away was the last to set it.

In a session, main also takes a copy of what the devices play
(`src/midi/capture.rs`), and adds what other people play to the same list
(`src/midi/peers.rs`). Everything held and every half-read fine controller is
kept per person and device, so two people with the same controller do not mix.
Every note a module hears start ends exactly once, whatever the device sends,
and `$midiCV` keeps a list of strikes rather than notes, so a note two people
hold sounds until both let go. It keeps one of pedals too, and sustains a
channel until its last pedal comes up. Both lists carry over a patch edit, which
ends what the new params no longer listen to.
A device's name is never freed, as its last message may be dropped in the
callback, so only so many names are taken from the network.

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
