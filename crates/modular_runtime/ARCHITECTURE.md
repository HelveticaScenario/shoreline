# Module architecture

A **module** is one box in a patch: an oscillator, a filter, a sequencer.
Its author writes, in Rust, what it reads, what it puts out and how it computes
one sample. This area supplies the rest: the macros that make that something the
engine can play, the cables between modules, and what the editor shows.

**Covers:** `crates/modular_runtime/src/`, `crates/modular_derive/src/`, `crates/modular_core/src/`

- `crates/modular_runtime/` holds the types a playing module uses.
- `crates/modular_derive/` holds the macros that write code against them.
- `crates/modular_core/` gathers every module into one registry, and tests them
  together.

The modules are in the `crates/modular_mod_*` crates, and
[the engine](../modular/ARCHITECTURE.md) plays them.

## What a module is

A module is a struct with up to four fields:

| Field        | Holds                                                               |
| ------------ | ------------------------------------------------------------------- |
| `params`     | Its inputs and settings, as the patch gave them                     |
| `outputs`    | The sample it is computing, for each output                         |
| `state`      | What it remembers from sample to sample, once for the whole module  |
| `lane_state` | The same, once per lane (a lane is one voice of a polyphonic cable) |

`crates/modular_mod_utilities/src/lag.rs` is a small one to read first, and
`crates/modular_mod_core/src/oscillators/sine.rs` one that also renders blocks.

The macros generate the rest:

- `#[module]` writes a wrapper around the struct, which holds a block of output
  samples and implements `Sampleable` (`src/types.rs`), the only interface the
  engine sees. It also writes the constructor, the reader of the patch's JSON
  params, and the module's schema.
- `#[params]` turns each field's `#[input(…)]` into its docs, its schema and its
  default.
- `#[derive(Connect)]` walks every signal in the params, so cables can be found
  and resolved without knowing the params' type.
- `#[derive(Outputs)]` writes the output buffers and the outputs' schema.

## From patch to sound

The first two steps run off the audio thread, the rest on it.

1. **Analyse.** The engine reads every module's params, collects their cables,
   and finds the feedback loops and a producer-first order
   (`crates/modular/src/graph_analysis.rs`).
2. **Build.** `src/patch.rs` settles which modules are stereo, constructs them
   all, running each one's `init`, then settles bounds and which outputs are
   read. `prepare_resources` runs last, for heavy work on a file, such as a
   wavetable.
3. **Transfer.** When the update lands, each new module takes over the state of
   the one it replaces (`transfer_state_from`), so an oscillator's phase and an
   envelope's level carry on.
4. **Connect.** Every cable looks up its source and keeps a pointer to that
   module's output buffer. Then `on_patch_update` runs on every module.
5. **Play.** `update` computes a sample, or `process_block` a stretch of them.

When a control moves, only the module that holds its value is rebuilt. The engine keeps
what step 2 settled (`Settlement`) and builds the new module to match, without
`prepare_resources`. Step 4 still covers the whole patch, so `on_patch_update`
also runs on modules that did not change.

### Why it matters where a value is computed

Transfer moves the old module's `state` into the new one, and its `lane_state`
for the lanes both have. What `init` wrote there is lost, while `params` stay
the new patch's. So:

- a value that depends on a param goes in `on_patch_update`, which runs after
  the swap;
- a value that depends only on the sample rate can go in `init`, as both modules
  run at the same rate;
- a value that depends on a live signal goes in `update`.

`AGENTS.md` has the full table of hooks.

## Signals, lanes and sides

A `Signal` is one voltage or one cable. A `PolySignal` (`src/poly.rs`) is a row
of them, one per **lane**. By default a module has as many lanes as its widest
input; narrower ones wrap round, so a mono cable reaches every lane.

A stereo lane has two **sides**, which are neighbours in memory: lane `l`, side
`c` is at `l * channels + c`. Most modules process sides as if they were more
lanes. A module says how it treats stereo:

- **Lift**, the default: stereo as soon as an input it reads lane by lane is.
- **Mono**: folds a stereo input to the average of its sides.
- **Stereo**: always writes both sides.
- **Derived**: stereo when the file it plays is.

## Blocks and feedback

Samples are kept in blocks (`src/block_port.rs`). A cable reads the sample its
own module is working on, and makes a source that has not got there catch up.

- Outside a feedback loop, a module fills as much of the block as it may at once
  (**Block mode**).
- Inside one, and always for the clock, it computes a sample at a time (**Sample
  mode**). A read that comes back round to a module still computing gets its
  previous sample.

The engine also stops every module at the point where an update may land, so the
state it hands over is never ahead of the sound.

A module marked `block` has a `process_block`, which reads whole rows of input
(`src/block_input.rs`) and is used in Block mode. It may decline by returning
`None`; the wrapper then tries shorter stretches, and `update` last.

## What the patch tells a module

- **Bounds** (`src/bounds.rs`): the two values a signal swings between, so a
  module such as `$remap` can tell its input's range. Which outputs have them is
  settled when the patch is built. Computed bounds are stored beside the samples,
  but only where something reads them.
- **Connected outputs**: `self.connected()` says which outputs a cable, scope,
  meter or the engine reads, so a module can skip work nobody hears.
- **Glides**: a `SwapGlide` smooths a param for a few milliseconds after an
  update, but only if that param reads something different from before. Keep it in
  `state` or `lane_state`, so it knows the value to glide from.

## Reaching the editor

`get_schema` joins a module's params, outputs and docs (`src/module_docs.rs`)
into one description, its **schema**. The native build writes them all to a file
(`scripts/build-native.mjs`), from which `src/main/dsl/typescriptLibGen.ts` makes
the types and hover text the editor uses. The Docs panel and the engine's check
of a patch (`crates/modular/src/validation/mod.rs`) read the same schemas.

A few modules, such as `$cycle`, also send the editor live state through a slot
made in advance (`src/module_state.rs`).

## Registering a module

Each category lists its modules three times: constructors, params readers and
schemas. Its crate joins the categories, and
`crates/modular_core/src/dsp/mod.rs` joins the crates. A new module goes in all
three lists.

## Rules

- **Nothing allocates from transfer onwards**, or the audio can drop out. Size
  memory while reading params, in `init` or in `prepare_resources`.
- **Only the audio thread touches a module once it has been sent.** The wrapper
  has no lock, so any other access is a data race.
- **Transfer comes before connecting.** Transfer swaps output buffers, and a
  cable resolved earlier would point into the wrong one.
- **`update` and `process_block` give the same samples.** Which one runs depends
  on the rest of the patch, so share the arithmetic, or patching a loop changes
  the sound.
- **`process_block` declines before it writes anything**, as the same samples are
  then computed again.
- **Skipping an unread output never changes the others.** Adding a scope must
  not alter the sound.
- **A module that stores bounds writes them with every sample**, or readers get
  stale ones. Debug builds check this.
