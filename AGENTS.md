# AGENTS.md

This file provides guidance to agents when working with code in this repository.

## Project Overview

"Shoreline" — a real-time modular synthesizer desktop app with a JavaScript DSL for live-coding audio patches. Electron + React frontend, Rust DSP engine exposed via N-API.

## Commands

### Setup

The macOS Syphon bridge builds the Syphon framework from a git submodule. Required after clone:

```bash
git submodule update --init --recursive
```

```bash
pnpm install               # Install dependencies (links from shared pnpm store)
pnpm start                 # Build native Rust module + launch Electron app (watches Rust changes)
pnpm start:release         # Same, on shipping (fat LTO) builds of the native module
pnpm build-native          # Build native Rust module only (dev-opt profile: release speed within a few percent, incremental)
pnpm build-native-test     # Quickest native build, for vitest/e2e when nothing is being measured
pnpm build-native-release  # Shipping native build (fat LTO); package/make use it
pnpm generate-lib          # Regenerate DSL TypeScript types after Rust N-API type changes
pnpm typecheck             # TypeScript type checking
pnpm lint                  # oxlint on src (also runs on pre-commit via husky)
pnpm lint:fix              # oxlint --fix
pnpm prove                 # Check the proof that performers' edits stay apart (needs Dafny)
```

### Testing

| Change type            | Test command                                 |
| ---------------------- | -------------------------------------------- |
| Rust DSP modules       | `pnpm test:rust:changed` or `pnpm test:rust` |
| DSL factories/executor | `pnpm test:unit`                             |
| N-API bindings         | `pnpm test:unit`                             |
| Renderer UI/UX         | `pnpm test:e2e`                              |
| Everything             | `pnpm test:all`                              |

After changing `src/main/session/changes/changes.ts` or its `proof/`, also run `pnpm prove` (about a minute), as CI does. `pnpm test:all` does not include it. It needs [Dafny](https://dafny.org) 4.11 and Z3: `$DAFNY` and `$Z3` name them when they are not on the path.

E2E tests require the Vite main/preload bundles (`.vite/build`) to exist — run `pnpm start` once first.

Tests use whichever native module was built last: build one with `pnpm build-native-test` when none is current. Measure performance only on `pnpm build-native-release` or `cargo bench` (which builds with the release profile), never on a dev or test build.

### Launching the app as an agent

Always set `MODULAR_BACKGROUND_LAUNCH=1` when launching the app (`pnpm start`, Playwright, or the built entry): the app never takes focus, its windows open behind the user's, and it runs on a throwaway profile so it never touches the user's running instance. Set `MODULAR_AUDIO_OUTPUT_DEVICE` / `MODULAR_AUDIO_INPUT_DEVICE` to a loopback device id (e.g. `coreaudio:BlackHole64ch_UID`) so test audio stays off the speakers and microphone. `pnpm test:e2e` sets all three. See the `verify` skill for driving the app.

## Architecture

`ARCHITECTURE.md` is the map of the whole app: its processes and threads, what happens when you press Update, and where each part lives. It links to a page for each larger area, kept beside that area's code. Read the map and the area's page before changing how something works.

**Keep the pages true.** A change that alters what a page describes (a step in a flow, a boundary between parts, a rule, a file it names) updates that page in the same PR. An area that grows its own flows and rules gets an `ARCHITECTURE.md` beside its code, linked from the map. `src/shared/__tests__/architectureDocs.test.ts` fails when a page names a file that doesn't exist or the map misses a page. Pages stay short: how the parts fit together and why, never a tour of the code.

Each page's **Covers** line lists the files and folders it describes; the page naming the closest path owns a file. A PR that changes covered code without changing its page fails CI until its description has a line saying why, such as `Architecture: no update needed, only styling changed`. Reread the page before writing that line. Tests and generated files don't count. A Claude Code hook (`scripts/architecture/stop-hook.mjs`) asks about each such page once per session, before the agent finishes.

### Data Flow

1. **DSL execution** — A patch is Shoreline: TypeScript plus track labels (`bass$2: $saw('c2')`, which declare tracks of the audio and video mixers) and inline bindings (`$sine(seq := $`c e`)`). `@shoreline/lang` (`src/lang/`) is the single pure-ESM parser, validator, and lowering engine (`parseShoreline`, `lowerShoreline`) producing a TypeScript 7 `SpanMap` back to the patch; new syntax goes there. `shoreline-lsp` is the only compiler (`src/lsp/runtimeCompiler.ts`, TS 7 `transpileModule`): a run waits for a server that starts or restarts, for up to 30 s, and is retried once when the server stops under it (`src/main/languageService/compileRequests.ts`). Tests compile with the same code through `runPatch` (`src/main/dsl/__tests__/runPatch.ts`). `src/main/dsl/executor.ts` runs the compiled JavaScript in a `node:vm` context with an execution timeout, producing a `PatchGraph` JSON structure, and maps every position back to `.sl` via `PatchPositions` (`src/lang/sourceMap.ts`). The Live UI panels (`extractControls.ts`, `trackSourceEdit.ts`, `eqSourceEdit.ts`, `keyframesSourceEdit.ts`) parse directly with `@shoreline/lang`.
2. **IPC transport** — The renderer sends the patch's source to the main process over Electron IPC (channels defined in `src/shared/ipcTypes.ts`), which compiles and executes it there.
3. **Validation and building** — `synthesizer.preparePatchAsync(graph)` validates the graph (`crates/modular/src/validation/`) and builds its modules (`crates/modular/src/prepared_patch.rs`) on a worker thread.
4. **Audio thread** — The finished patch crosses a lock-free command queue (rtrb SPSC) to the audio thread (`crates/modular/src/audio.rs`), which swaps it in and processes it. What it replaces returns through a garbage queue and is freed off the audio thread.
5. **Scope data** — Audio thread writes to ring buffer; renderer polls via `get_scopes()` N-API call; Monaco editor draws oscilloscope overlays.

### Crate Structure

- **Layer 0 — Pure DSP & Patterns** (no `modular_derive` or `modular_runtime` dependency): `crates/modular_dsp_common/` (shared utilities, LUTs, scales/chords, unison), `crates/modular_pattern/` (mini-notation & pattern system), `crates/modular_drums_dsp/` (TR-808/909 circuit & SIMD DSP), `crates/modular_mi_dsp/` (Mutable Instruments DSP engines), `crates/modular_filters_fx_dsp/` (SVF, analog filters, APF, multimode core, Beads DSP).
- **Layer 1 — Runtime & Proc-Macros**: `crates/modular_runtime/` (`Sampleable`, `types.rs`, `poly`, `block_port`, `block_input`, `bounds`, `params`, `patch.rs`, `module_docs.rs`) and `crates/modular_derive/` (proc macros for modules and outputs).
- **Layer 2 — Shoreline Module Crates**: `crates/modular_mod_core/`, `crates/modular_mod_drums/`, `crates/modular_mod_filters/`, `crates/modular_mod_fx/`, `crates/modular_mod_mi/`, `crates/modular_mod_utilities/`.
- **Layer 3 — Facade & Bindings**: `crates/modular_core/` (thin re-export facade, schema registration, benches, cross-category integration tests) and `crates/modular/` (N-API bindings `lib.rs`, audio callback `audio.rs`, validation `validation/`, MIDI `midi/`, command queue `commands.rs`).

### Frontend Structure

- **`src/main/`** — Electron main process (`main.ts` checks the CPU can run the addon, then loads `app.ts`), DSL runtime (`dsl/executor.ts`, `dsl/factories.ts`, `dsl/GraphBuilder.ts`).
- **`src/renderer/`** — React app (`App.tsx`), Monaco editor (`components/MonacoPatchEditor.tsx`, `components/monaco/`), UI components.
- **Editor language features** — `shoreline-lsp` (`src/lsp/`, forked as an Electron `utilityProcess` by `src/main/languageService/supervisor.ts`) speaks standard LSP 3.17 directly to Monaco (`components/monaco/languageServer/languageClient.ts`) over a transferred `MessagePort`. Internally it wraps native TypeScript 7 (`tsc --lsp --stdio` + an API session attached to it), `@shoreline/lang`, `@shoreline/prettier-plugin`, and a docs index that main builds from the module schemas, with zero TypeScript 5.9 or Prettier in the renderer. Tests run against the real server through `src/lsp/__tests__/lspTestHarness.ts` and `src/main/languageService/__tests__/supervisorHarness.ts`.
- **`src/preload/`** — Electron context isolation bridge.
- **`src/shared/`** — Shared IPC types.

## Critical Safety Rules

### Thread Safety (violating these causes UB or crashes)

- **NEVER** call `Sampleable` trait methods on a module once it has been sent to the audio thread.
- **NEVER** clone module `Arc`s and send them across threads.
- **NEVER** access `Patch::sampleables` from outside `AudioProcessor`.
- **ALWAYS** use the command queue for main-to-audio communication.

### Real-Time Audio Thread

- **No heap allocation on the audio thread.** No `Vec::new`, `Box::new`, `String`, `HashMap`, `.clone()` of heap types in `process` or anything it calls.
- **Allocate in `init` or param deserialization** (both run off the audio thread, usually on a worker). `process` should only operate on pre-allocated memory.
- Store initialized data on the params struct with `#[serde(skip)] #[schemars(skip)]` for fields hidden from serialization.
- Once deserialization is complete, treat the params object as immutable — `process` reads but never mutates it.

### Module Lifecycle Hooks (`init` vs `on_patch_update` vs `update`)

A module has three places to put logic. Pick by **how often the inputs change** and **what's resolved yet**. Lifecycle order on every patch update is:

```
init (construct, off the audio thread) → transfer_state_from → connect → on_patch_update → … → update (per sample)
```

| Hook                                     | Opt-in                                          | When/thread                                                                          | Put here                                                                                                                                                                                             |
| ---------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fn init(&mut self, sample_rate: f32)`   | `has_init` flag                                 | Once at construction, off the audio thread, **may allocate**                         | Heap allocation; one-time seeding of runtime state (phases, RNG); **sample-rate-only** derived constants.                                                                                            |
| `fn on_patch_update(&mut self)`          | `patch_update` flag + `impl PatchUpdateHandler` | After every patch update, once all modules are connected, audio thread, **no alloc** | **Param-derived** constant caches; anything needing the resolved graph (connected modules, `Wav::sample_rate()` — resolves in `connect()`). No `sample_rate` arg, so capture it in `init` if needed. |
| `fn update(&mut self, sample_rate: f32)` | —                                               | Every sample, audio thread, hot path, **no alloc**                                   | Only work that reads a live signal (`PolySignal::get_value`/`value_or` — may be a cable varying per sample) or evolving state. Never recompute lifetime-constant work here — hoist it.               |

**Why param-derived caches must NOT go in `init`** (the clobber rule): on a patch update every module is reconstructed, then `transfer_state_from` does `std::mem::swap` on the **entire `state` struct** to preserve runtime continuity — overwriting anything `init` computed into `state`. So a value derived from a non-signal param (recomputed when that param changes) must be set in `on_patch_update`, which runs _after_ the swap and reads the current `self.params`.

**Why sample-rate-only caches are fine in `init`:** a transfer only happens between two modules at the same engine rate (a rate change rebuilds the processor — it is not a state transfer), so the swapped-in old value equals what `init` would compute. `init` also runs **before `connect()`**, so it cannot read connection/topology state.

Examples: `supersaw` — `init` seeds phases + `inv_sample_rate` (sr-only); `on_patch_update` computes `voice_t`/`gain`/`voices` (param-derived). `sampler` — `rate_ratio` is in `on_patch_update` because `wav.sample_rate()` only resolves in `connect()`. Test harnesses that build a module directly must mirror this: call `init` then `on_patch_update` before driving `update`.

**Connected outputs.** `self.connected()` returns one flag per output (`self.connected().lp`): whether a cable, a scope or meter, or the engine reads it. The patch settles it before the module ships, so it is current in `on_patch_update`, `update` and `process_block` but not in `init`; a module no patch settled (a test harness, a lone `insert_modules`) has every output connected. It is purely a performance hint, since a disconnected module keeps running: an output that stays connected must render bit for bit the same whichever others are read, so skip only work that feeds disconnected outputs alone. Stateless work (output shaping, VCAs, mixes) can always be skipped. State that shapes only a disconnected output, such as its downsampler, may pause and resume stale, as long as the output rejoins the always-connected render within a few milliseconds of being read again. Never pause state a listener would hear restart, like a phase, an envelope or a sequence position. `check_connections_agree` in `tests/block_common` checks both rules (`$multimode` is the model).

**Block modules (`#[module(block)]`).** The module keeps its per-sample `update` and adds `fn process_block(&mut self, outputs: &mut XBlockOutputs, range: Range<usize>, sample_rate: f32) -> Option<()>`. The wrapper runs `process_block` in Block mode and `update` in Sample mode (feedback cycles). Put the per-sample math in one shared function (or a `LaneState::step`) that both call, so the paths cannot drift; each block module's `tests/block_<module>.rs` checks its paths agree bit for bit and stay allocation-free, using the harness in `tests/block_common`. `process_block` resolves each input once per range and writes straight into the block buffers. `#[derive(BlockInputs)]` on the params struct generates `params.block_inputs(range, lanes, &mut scratch)`, which resolves every `PolySignal` and `Option<PolySignal>` field at once; a disconnected optional input reads as its `#[input(default)]`, which `#[params]` also exposes as `Params::<FIELD>_DEFAULT` for `update`'s `value_or`, or as `None` with `#[block_input(optional)]` (an input whose absence changes behaviour, like `sync`). Inputs resolved at other lane counts use `PolySignal::block_input` and `block_input_or` directly — `block_input::map` for elementwise math. `process_block` must not read `self.outputs` or `current_block_index()`: the wrapper updates neither in Block mode. Return `None` (before writing anything) to fall back: the wrapper retries shorter sub-ranges, then `update` slot by slot. Pays off where per-sample input reads dominate (cheap modules like `$amp`) or where per-lane work can be hoisted out of the slot loop for a constant input; not where the cost is per-sample memory reads, such as `$grains`. Measure with `cargo bench -p modular_core --bench patch_bench` and real patches before converting.

### Detecting audio-thread allocations (dev-only)

`pnpm build-native-alloc` builds the rust code with a runtime allocation detector compiled in (`--features=alloc-detector` on `crates/modular`). It installs a `#[global_allocator]` that flags any heap allocation/deallocation made on the audio thread and writes a warning to **stderr** — the `rust`-labelled stream in the `concurrently` output — naming the offending module and the call site, e.g.:

```
[alloc-detector] AUDIO-THREAD ALLOC in module "osc_3" — 48 bytes (×127 since last report). Move allocation out of process()/update() into init()/on_patch_update() (see AGENTS.md lifecycle rules).
[alloc-detector]     at with_capacity<f32> (library/alloc/src/vec/mod.rs:524)
[alloc-detector]     at update (crates/modular_mod_<category>/src/<module>.rs:<line>)
[alloc-detector]     at process_all_modules_to (crates/modular/src/audio.rs:<line>)
```

Use it to verify the "no heap allocation on the audio thread" rule above. Notes:

- **Opt-in only.** Plain `pnpm build-native` never compiles the detector in (zero cost, byte-identical binary). The detector installs a process-wide global allocator — never enable the feature in a shipped build.
- **Auto-attribution.** Module profiling is force-enabled so attribution works with the editor profiler closed. Allocations on the audio thread but outside any module/scope frame report as `"<unknown>"`; their stack still names the code.
- **Call sites.** The audio thread records each event's return addresses (no allocation, no lock); the logger resolves them and prints a stack in full the first time, then just its innermost workspace frame. Only the first few events of each callback get a stack, so an allocation made every sample stays cheap to flag.
- **Detect-and-flag, never fail.** The real `System` allocation always runs first; the detector only records. All formatting/logging happens on a background thread, never the audio thread. Dropped/dealloc events and running totals are summarized periodically on the same `[alloc-detector]` stderr stream.

## Conventions

### Voltage Standards

- **V/Oct pitch**: 1V/oct, 0V = C4 (~261.63 Hz).
- **Gates/triggers**: `GATE_HIGH_VOLTAGE` (5V) high, `GATE_LOW_VOLTAGE` (0V) low. Constants in `crates/modular_dsp_common/src/utils/` (module directory).
- **Gate detection**: Schmitt trigger with hysteresis — high threshold 1.0V, low threshold 0.1V. Use `SchmittTrigger::default()`.
- **Output attenuation**: `AUDIO_OUTPUT_ATTENUATION` in `crates/modular/src/audio.rs`.

### Adding/Changing Module Params

1. Update param structs + DSP in `crates/modular_mod_*/src/**/*.rs` (and Layer 0 `crates/modular_*_dsp/src/**/*.rs` for pure DSP kernels).
    - Put `#[params]` above the params struct's `#[derive(...)]` and document every field with `#[input("description", …)]` (never `///`). Signal fields need `type` (`audio`, `control`, `pitch`, `frequency`, `gate`, `trig`). `range` is the usable range shown in the docs: values past it are clamped, rejected or do nothing more, and either side may be open (`(0.0, ..)`). `control_range` is a control's slider span, required when `range` is open. A default that depends on other params adds `default_doc`, the default in words (`"0 if decay is set, otherwise 5"`), which the docs show in place of the number. Outputs are documented only in `#[output("name", "description", type = …)]`, where `type` is `cv`, `pitch` (a V/Oct output, which pitch and frequency inputs prefer), `gate` or `trig`.
    - The docs list params and outputs in declaration order, so declare them in the order a musician reads them, positional params first in call order (`tests/input_metadata.rs` checks the positionals).
    - An optional gate that belongs to another input (the notes of a chord, the steps of an index) takes `gate_from = <input>`: left out of a patch, the DSL patches it to the `_gate` of the module playing that input, lane for lane, when every lane comes from one (`$midiCV`, a pattern); `undefined` leaves it unpatched (`$arp`).
    - Descriptions are short and musical. They don't restate what the editor already shows beside them: the range, the default or the V/Oct unit.
2. Wire schema/validators in category modules (e.g., `oscillators/mod.rs` via `install_constructors` / `install_param_validators`).
3. Rebuild N-API (`pnpm build-native`) to refresh `crates/modular/index.d.ts`.
4. Adjust DSL factories in `src/main/dsl/factories.ts` if needed.

A param whose edits would click (a gain, a cutoff, a mix amount) glides across patch updates: keep a `SwapGlide` in `state`/`lane_state` and feed it with `glide.update(value, param.glide_mark(lane), sample_rate)`. It glides only when that param's source changed in the swap, so live modulation and unchanged cables pass through untouched; no hook is needed. The per-sample check still costs a few operations per lane, which shows on modules that do little else (`$signal`, `$curve`): give those a block path that returns `None` while `param.glides_pending(glides)` and otherwise reads the param raw and calls `param.settle_glides`, and use `glide.follow` in `update` so both paths agree.

**Bounds.** An output can carry bounds: the two values its signal swings between, in order (`.range(5, 0)` is `(5, 0)`), stored per lane per slot beside its samples and read through the same paths, so a reader always sees the bounds of the sample it read (`PolySignal::get_bounds`, `block_bounds`). An output with a `range` (and every gate or trigger) is bounded by it. `#[output(…, bounds = params)]` declares one the module bounds from its own params (`$remap`); `bounds = input` one whose bounds come from the inputs tagged `#[input(…, bounds)]`, bounded when they all are (the operators, `$round`, `$slew`); `#[input(…, bounds = constant)]` tags one that must also hold a constant (`$div`'s divisor), and `#[params(declares_range = (min, max))]` also bounds them by two optional params whenever both are set (`$clamp`, whose limits are its range over a value that holds still, and `$signal`, whose declared range is its range whatever its value); and `#[input(…, bounding = (Clamp, Blend))]` on an optional enum param leaves them unbounded for its other values and, for the listed values or unset, bounds them only when the tagged inputs give a range (`$erratic`'s `mode`); the schema states all of this, so the DSL types a result ranged by the same rule. `#[params(reads_bounds = …)]` names inputs the module reads bounds from for itself (`$remap`'s unset input range), and `settles = …` fixes, once per patch, a choice made from which inputs are bounded or ranged (`$erratic`'s unset mode). `Patch::settle_bounds` settles which outputs are bounded when the patch is built, and which of those are ranged, their bounds swinging rather than held by constants (`Settled`), so a feedback cycle that only feeds itself stays unbounded, and gives storage only to bounded outputs something reads. A module whose output stores bounds writes them with every sample: `PolyOutput::set_bounds` in `update` when `stores_bounds()`, and in `process_block`, before the samples, one row via `block_bounds` and `fill_bounds_with`, or per slot via `block_input::map_bounds`; these decline, writing nothing, when an input's bounds move within the range, and a debug build asserts no render leaves bounds unwritten. A monotonic rule maps the input's bounds through the module's own sample function (`Bounds::map`, `Bounds::combine`), so the two cannot drift; `tests/bounds.rs` checks lock step on every read path, and each ruled module's `block_<module>.rs` checks its bounds paths agree with `check_bounds_agree`.

### Module Docs

A module's reference docs are one `const NAME_DOCS: ModuleDocs` beside it (`crates/modular_runtime/src/module_docs.rs`), named in `#[module(name = …, docs = NAME_DOCS)]`. A `///` on a `#[module]` struct is a compile error. It holds:

- `summary`: 1–6 words;
- `description`: 1–3 sentences of inline markdown, never explaining individual params, except to flag a param behaviour surprising enough to need a prominent note (`$adsr`'s sustain);
- `categories`;
- `sections`: titled body, `DocTable` and examples, only for real reference material such as a syntax guide;
- `examples`: titled patches that run as written, formatted as the editor's Format Document prints them (Prettier with `DEFAULT_PRETTIER_OPTIONS`). A multi-line example is an indented raw string opening on its own line; the schema strips the indent.
- Examples never clip. The output reaches full scale at ±20 V (`OUTPUT_FULL_SCALE_VOLTS`), so one ±5 V voice has 12 dB of headroom, but chords, unison stacks, resonant filters, reverbs and products of two signals pass it. Keep every track's peak below 20 V, judged over at least 16 s, with chords played or MIDI notes held where the example takes them, by lowering the track with `.track({ gain })` (5 is unity, 4.5 halves the level, 4 quarters it). This holds for every patch the app shows: module and global docs, the guide, and the cheat sheet. The one exception is an example whose point is catching overload (`$softClip` at the end of the chain): its tracks may pass 20 V as long as what reaches the output stays within full scale.

Monaco shows the description, sections and first example; the Docs panel's Modules page shows everything. A global's docs take the same shape in its `GLOBALS` entry (`src/shared/dsl/globalDocs.ts`), beside its TypeScript declarations, and the Globals page shows them; a module the DSL builds from other modules (`$delay`, `$super`) takes it in `src/shared/dsl/dslModuleDocs.ts`, and the Modules page lists it beside the rest. `referenceDocs.test.ts` checks every module's and global's docs for this shape and each example's formatting, and `generatedExampleValidity.test.ts` runs every example.

### Experimental Modules

`#[module(name = "$comp", docs = COMP_DOCS, args(input), experimental)]` marks a module experimental; the editor's hover, completion and signature help, and the Docs panel tell users its sound and params may still change, so its `ModuleDocs` never says so itself.

- **Mark a module experimental** when any of these hold: its API (name, params, ranges, outputs) isn't settled; its sound hasn't been validated against a reference or by listening; a planned feature would change its param shape; it is one of several competing candidates.
- **Not a reason:** failing the alloc audit or another engine rule. A module that breaks those never merges.
- **Graduate** by deleting the flag (the name stays, so patches keep working) once param conventions are followed (0–5 knob ranges, V/Oct), docs and runnable examples exist, tests exist, the API has been stable for a while, and the user signs off explicitly.
- Changes to an experimental module's API or sound are still breaking changes: changelog kind `Breaking`.
- `pnpm experimental:report` lists experimental modules and flags those unchanged for over 60 days as overdue; every release PR includes it.

### Reserved Member Names

When adding methods to `BaseCollection`, `Collection`, `CollectionWithRange`, `DeferredCollection`, or patterns (`PATTERN_METHODS` in `src/main/dsl/miniNotation/index.ts`), add the method name to `RESERVED_MEMBER_NAMES` in `crates/reserved_member_names.rs` (the pattern methods `groove`, `lanes` and `velocity` are exempt). This is the single source of truth shared by the Rust proc-macro and, via NAPI, the TypeScript tests that check the list against the classes.

The list limits module names. Every module whose first argument is a signal is a chain method of collections (`$lpf` as `sig.lpf(...)`, `$mi.chorus` as `sig.mi.chorus(...)`), so the first segment of a module's name after its `$` cannot be reserved: `#[module]` rejects `$track` and `$track.soft`. A pattern is the `$cycle` that plays it and has every collection member beside its own methods, so those names are reserved too; `$cycle` itself is exempt, as the module a pattern's `.cycle(...)` calls. A module's outputs sit behind an underscore (`seq._gate`), so an output may take any name. A module the DSL exposes starts with `$`, an internal one with `_`.

### Code Organization

- Break files over ~400 lines into smaller domain-specific modules.
- Patch graphs are the contract — update Rust types in `modular_runtime::types` (re-exported as `modular_core::types`), not TypeScript.
- Prefer Electron APIs over web/React APIs when either could solve a task.

### Visual Design

Shoreline uses the **Phosphor Chalk** design language: dark, soft, and inviting. Chromatic accents stay restrained (`OKLCH C <= 0.145`, `L ≈ 0.67–0.83`) so colors feel soft, matte, and luminous against pure achromatic dark grounds (`#0a0a0a`, `#111111`, `#161616`, `#1c1c1c`, `#262626`). UI chrome runs on a `14px` monospace base (`--text-base`), no text smaller than `11px` (`--text-xs`), controls `22px`, `28px` or `32px` tall (`--control-sm`, `--control-md`, `--control-lg`), soft `4px` corners (`--radius-md`), and critical alerts use muted crimson (`--status-danger-fill` paired with `--status-danger-ink`).

- **Use UI primitives first.** Build dialogs, banners, callouts, buttons, icon buttons, badges, tabs, segmented controls, and form fields from `src/renderer/components/ui/` (`Dialog`, `Banner`, `Callout`, `Button`, `IconButton`, `Badge`, `SegmentedControl`, `Tabs`, `TextInput`, `Select`, `Checkbox`, with `Dialog`, `Select`, `Tabs`, `SegmentedControl`, and `Checkbox` built on `@base-ui/react`) instead of rolling bespoke backdrops, button styles, or modal headers.
- **Use semantic design tokens only.** All colors, typography sizes, spacing steps, radii, shadows, z-index layers, and tints live in `src/renderer/design/tokens.ts` (Monaco, Canvas, overlays) and `src/renderer/design/tokens.css` (DOM), with the shared 9-hue chalk palette in `src/shared/palette.ts`. Never write raw color literals, raw `font-size`/`border-radius`/`box-shadow` values, or ad-hoc `color-mix()` calls in component stylesheets or TSX.
- **Respect contrast and surface rules.** All readable text uses `--text-primary` (`#cccccc`), `--text-secondary` (`#8f8f8f`), or `--text-tertiary` (`#808080`); `--text-muted` (`#555555`) is reserved for disabled states and non-essential decorative chrome. Text on filled chalk surfaces uses `--text-inverse` (`#0a0a0a`), never white; `--status-danger-fill` pairs exclusively with `--status-danger-ink`.
- **Keep the guardrails green.** `src/renderer/design/tokens.test.ts` enforces TS/CSS token lockstep, OKLCH chroma/lightness bounds, WCAG 2.2 AA contrast (`>= 4.5:1`), zero raw color literals across CSS and TSX, tokenized typography/radii/shadows/tints, and no bespoke modal backdrops. Run it after any UI change.

### Comments

**The codebase is a present-tense artifact. It must read as though it was written this way from the start.** This is a hard invariant, the single most important rule here — never relaxed, no exceptions:

- **No history, anywhere.** Never reference commits, PRs, tickets, or past states — no "used to", "now", "previously", "formerly", "renamed", "instead of", "we changed", "this was". History lives in git, and only in git.
- **No roads not taken.** Never mention alternatives considered, decisions made, approaches rejected, or bugs once present. The current code is the only thing that exists; comments describe what must be true, never what once was. (A regression test states the invariant it guards, not the bug it fixed.)

Within that invariant, comment well:

- **Only the non-obvious.** Explain a constraint, invariant, unit, or consequence a reader needs to use the code correctly. If the code is clear, leave it uncommented.
- **Short and complete.** One or two full sentences. Cut jargon and detail the reader doesn't need.
- **No redundant restatement.** If a comment re-says the line below it, delete it.
- **Don't over-comment.** Match the surrounding file's density. Spend comments on safety/thread-safety/real-time rules and boundary semantics (IPC, DSL, Electron quirks).
- **Leave nothing dead.** No commented-out code; no unowned `TODO`/`FIXME`.

Models to emulate: `crates/modular_runtime/src/types.rs` (safety invariants), `src/main/bufferSwitch.ts` (boundary semantics).

### Changelog

Every PR that changes something a user can notice adds a release-note entry: `pnpm changelog:new -k <Kind> -b "<text>"`, which writes `.changes/unreleased/*.yaml`. CI fails a PR that changes `src/` or `crates/` without one unless it is labelled `no-changelog` (refactors, internal tooling, test-only work). Users read these in the app before deciding to update, so write for musicians, not developers:

- **Kinds:** `Breaking` (a patch that ran on the last release can sound or behave differently, or stop running — includes any change to an experimental module's API or sound), `New`, `Improved`, `Fixed`. `Breaking` bumps the minor version (pre-1.0); the rest bump the patch.
- **Write against the last release, not the last PR.** A release's notes describe what changed since the previous published version, read as one list. Before adding an entry, search `.changes/unreleased/` for the names your change touches (`grep -rn setLanes .changes/unreleased`): if an entry already covers that feature, edit it so it describes the result instead of adding one. Changing something users never had is not `Breaking`; renaming it rewrites the existing entry's names and examples, and removing it deletes the entry. CI accepts an edited or deleted entry the same as a new one.
- **Say what the user can now do or what changes in their patch.** Name modules and params as they appear in the DSL (`$comp`, `attack`). No internals: no crate, file, struct, thread, or refactor names.
- **One entry per change, one or two sentences.** Several entries in one PR are fine when it ships several user-visible changes.
- **Every `Breaking` entry shows the migration**: a short before/after code block of a patch.

Entries are reviewed in the PR diff; the release PR collects them. Before merging the release PR, read its notes as a whole and merge or reword entries that overlap.

### Releasing

Nothing is committed to master except through a PR. On every push to master, the Release PR workflow runs `scripts/release/prepare.mjs` and keeps a `Release vX.Y.Z` PR (branch `release/next`) up to date: it batches the pending entries into `.changes/vX.Y.Z.md`, regenerates `CHANGELOG.md`, and sets `package.json`'s version. Merging that PR ships the release: `release.yml` creates a draft GitHub release whose notes are that version's entries, builds every platform into it, and publishes it once all uploads succeed. To force a specific version (e.g. `v1.0.0`), commit `.changes/release-as` containing it; the next prepare consumes it.

Every other push to master publishes a canary (`canary.yml`): a GitHub prerelease versioned `X.Y.Z-canary<seconds>`, where `seconds` is the commit's Unix time and `X.Y.Z` is the version the pending entries would release, or that of a published canary when that is higher. Merges that land while a canary builds share the next one, and only the ten newest are kept. A canary is a separate app, Shoreline Canary, which installs beside Shoreline with its own profile and icon and updates only to newer canaries. Its identity comes from the `name` and `productName` that `prepare.mjs --canary` writes to `package.json`, so take the app's name from there, never a literal. It updates from its own release's assets (`src/main/updateFeed.ts`), because update.electronjs.org serves only full releases. Both workflows build through `build-app.yml`.

## Tooling

- **Node 26.15.0 / pnpm 12.28.0** pinned in `mise.toml`, which local setups and CI both install with mise; pnpm's pin is repeated in `packageManager`, so bump the two together. `pnpm-workspace.yaml` uses `nodeLinker: hoisted` (shared content-addressable store via CoW clones/hardlinks, while keeping per-worktree `node_modules` self-contained for Electron Forge, `patch-electron-plist`, and sandboxed agents), `pmOnFail: ignore` (pnpm never downloads the pinned version itself), and `allowBuilds` (the only dependencies whose build scripts run). pnpm 12 rejects any setting in `pnpm-workspace.yaml` it does not recognize. Worktree setup (`.config/wt.toml`) runs `pnpm install --frozen-lockfile --prefer-offline`.
- **Rust edition 2024**.
- **Release targets**: macOS arm64 + x64, Windows x64, Linux x64. x86_64 builds assume `x86-64-v2` (root `.cargo/config.toml`), so benchmark that build, never `-C target-cpu=native`.
- **sccache** (when it is the rustc wrapper) runs in client-side mode via `[env]` in the root `.cargo/config.toml`, so killing a build cannot drain the shared server's jobserver tokens. Keep that setting; sccache ignores it while `SCCACHE_ERROR_LOG` is set. If builds still sit at 0% CPU on every worktree, run `sccache --stop-server`, which restores the pool.
- **Husky pre-commit hooks** run Prettier on `*.{ts,tsx,js,jsx,mjs,json,css,md}` and `cargo fmt` on Rust files.
- **Vitest** for JS/TS tests, **Playwright** for E2E, **cargo test** for Rust.
