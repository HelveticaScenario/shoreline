# `$grid` — a live step sequencer for monome grid (and friends)

`$grid` is a control, like `$slider`: a sequencer whose steps live in a string literal in the patch, and which a monome grid plays live. A press on the grid changes the running sequencer at once and rewrites that one literal. It never evaluates the patch, so other edits that haven't been applied stay unapplied.

```js
bass: $saw($grid('c2 ~ eb2 _ g1 ~ c2 [c2,g2]'))
hat:  $noise().amp($perc($grid('x ~ x? x ~ x x*2 ~')))
mel:  $sine($grid('0 2 4 <7 9> ~ 4 2 ~', { scale: 'c4(minor)', stepsPerCycle: 8 }))
```

The steps are written in **step notation**, a strict subset of mini-notation built for grids. Every step string is valid mini-notation and plays the same, so nothing new has to be learned. The subset is what lets the grid and the text map onto each other exactly.

---

## 1. Why a control, not a takeover of `$\`…\``

A `$\`…\`` literal becomes a JavaScript pattern object, which `const`s, `.trans`, `.scale`, interpolation and functions can reshape before any `$cycle` sees it. Its link to the engine only exists when the patch is evaluated. A grid driving such a literal would have to re-run the patch (applying every pending edit) or reconstruct the transforms itself.

A control has no such gap:

| | `$slider` | `$grid` |
| --- | --- | --- |
| Live value | a number | a step string |
| Bound to its running module by | its call site, anchored in the document (`createControlAnchors`, `src/renderer/app/controlAnchors.ts`) | the same |
| Found in the live document by | `extractControls` (`src/lang/controls/extractControls.ts`) | the same, extended to `$grid` |
| A gesture | `setModuleParam` + rewrites the value literal, one undo step | the same, with the steps literal |
| Patch evaluation | the literal is the value | the literal is the steps |

A grid has no text to show, so a `$grid` needs no label. Its identity is its call site:

- **Binding.** Evaluating records each `$grid`'s module ID with its call's source location. The renderer anchors the callee name `$grid` with a tracked decoration, as it does for sliders, so the call stays bound to its running module however the code around it changes.
- **Index.** A `$grid`'s index is its position among the `$grid` calls in the live document. This is the order the grid's picker shows them in (§5.1). The index is only for display and choosing; edits are routed through the anchor, so adding a `$grid` above an attached one doesn't move the attachment.
- **Evaluation.** The module keeps an ordinary implicit ID. Evaluating rebuilds the anchors from the new source locations, the attached call resolves to its new module ID through its anchor, and the similarity remap hands the `$cycle` state over, as it does for every module.

Because the steps are a plain literal argument, nothing in JavaScript sits between what the grid writes and what the engine plays.

---

## 2. The DSL

```ts
$grid(steps: string, options?: {
    stepsPerCycle?: number;  // default 16 (or the step count, if fewer); 32 steps at 16 per cycle play over 2 cycles
    scale?: string;          // e.g. 'c4(minor)': numbers are degrees and the grid's keyboard is in key
    group?: ControlGroup;    // a $cGroup: its $grids show as lanes of one page (§5.3)
}): Collection             // the $cycle outputs: pitch (main), gate, trig, …
```

- **Literal arguments.** `steps` must be a string literal (or a template with no interpolation) and `options` an object literal of literals, so the grid can always write them back. `extractControls` rejects anything else with a diagnostic on the argument.
- **Signals, not a pattern.** `$grid` returns the sequencer's signals, not a pattern, so pattern methods (`.trans`, `.fast`, `.struct`) aren't available on it. Each would rebuild the pattern in JavaScript and cut the live link. What they would do lives in `options`, which are module params the grid can change live too. Signal-level chaining works as normal (`.add`, `.cycle` outputs, `$perc(...)`).
- **Engine.** `$grid` is a `$cycle` with a new pattern source kind, so it gets the voices, glide, groove and outputs `$cycle` already has:

```rust
// crates/modular_mod_core/src/seq/seq_value.rs
pub enum SeqPatternSource { …, Steps(StepPatternPayload) }

pub struct StepPatternPayload {
    pub steps: String,          // step notation, parsed in Rust
    pub steps_per_cycle: u32,
    pub scale: Option<String>,
}
```

Rust parses `steps` with its existing mini-notation parser (`crates/modular_pattern/src/mini`) and checks the subset. It lowers the result to `[s₀ s₁ … sₙ₋₁]/(n / steps_per_cycle)` and applies the scale exactly as `.scale` does. So the param the grid sends is a few dozen bytes of JSON: the main process never builds an AST, and the renderer never parses anything on the audio path. Main parameter deserialization stays off the audio thread, as the engine rules require.

---

## 3. Step notation

A space-separated list of steps, one per grid column, at a fixed rate of `stepsPerCycle`.

| Step | Meaning | Grid |
| --- | --- | --- |
| `c3`, `eb`, `0`, `4`, `2+`, `x` | a note, degree (with alteration) or bare trigger | onset at that pitch / row |
| `c3:M7`, `eb:m7^1` | a chord symbol | root + chord tones |
| `[c3,e3,g3]` | notes together | several pitches in one column |
| `~` | rest | empty |
| `_` | tie: the previous step holds through this one | tail cell |
| `s*2`, `s*3`, `s*4` | ratchet | ratchet flag |
| `s?`, `s?0.25` | probability | dim / flicker |
| `<s s …>` | the step per cycle: `<c3 ~>` plays every other cycle (trig condition 1:2) | per-cycle step |

Modifiers combine in one order, `<…>` innermost, then `*`, then `?`: `<c3 eb3>*2?0.5`. A tie can't follow a rest. Whitespace and line breaks are free, so a 32-step sequence can be written as two lines of 16.

Left out, since a grid has no honest way to draw them: `[a b]` subdivisions (use more steps per cycle), `@`, `!`, `|`, euclid, `{…}`, `/`, `.` feet and top-level `,`. Each one is a diagnostic naming the step-notation equivalent, for example "`c(3,8)` isn't step notation: write it out as `c ~ ~ c ~ ~ c ~`".

**Formatting written back by the grid.** The grid rewrites the whole steps string, and keeps the user's layout where it can: the same line breaks (by step count per line), the rest spelling (`~` or `-`), the accidental spelling, and octaves left out if every note left them out. The quote style is never changed.

**Several lanes (drums).** Several `$grid` calls make several lanes. A `{ group }` lets the grid show a group's grids as lanes of one page (§5.3).

---

## 4. Live behaviour

### 4.1 A press

1. The main process (`src/main/grid/session.ts`) updates its step model and calls `synth.setModuleParam(moduleId, '$cycle', params)` at once. The sound changes without a round trip to the renderer.
2. It sends `GRID_STEPS {moduleId, steps, options}` to the renderer.
3. The renderer finds the `$grid` call at the module's anchor offset in the **current** document, the way a slider drag does. It rewrites only the steps literal (and `options`, if a param page changed them) as one undo step per gesture, through the panel `EditGesture` path. Nothing else in the document changes or runs.

A held gesture (hold a step and choose a pitch, set a length) is one undo step. Undo from the editor reverts the literal. The renderer then pushes the reverted steps through the same `setModuleParam` path, and the grid redraws from them, just as a slider jumps back after an undo.

### 4.2 Editing the literal by hand

While a grid is attached to a `$grid`, its steps literal is read-only. A tracked decoration marks it, and the editor switches to read-only whenever a selection touches the literal (with `readOnlyMessage` "Played from the grid"). Format Document and other programmatic edits skip it. Without the lock, text typed but not yet evaluated would be silently overwritten by the next press.

Detaching the grid (from its control row or the editor) unlocks the literal. Text edited by hand applies on the next evaluation like any other literal, and the grid re-reads the param on attach.

### 4.3 Patch evaluation

Evaluating rebuilds the anchors, and the attached call resolves to its new module ID. The similarity remap hands the `$cycle` state to the new module, so the sequencer keeps its position and voices. After the run the grid re-reads its steps from the patch. They match, since the literal is what the grid last wrote. If the call is deleted (its anchor is gone), the grid falls back to its picker.

### 4.4 Lights

The `$cycle` live state gains `step: u32` and `cycle: u32`: the step index and cycle count of the last query, written on the audio thread into the existing `Copy` highlight slot with no allocation. A narrow N-API getter, `getGridState(moduleIds) → Uint32Array`, gives main the playing step of every attached grid once per LED frame (≤ 60 fps). The cursor moves over rests and follows groove and swing exactly, because it comes from the engine rather than from a clock estimate.

---

## 5. On the grid (monome 128, 16×8)

Row 7 holds the controls on every view:

```
row 7:  [S][R][L][P] [◀][▶][−][+]  [c1][c2][c3][c4]  [⇧][↶][⌂][✕]
         views         page  octave  cycle lens       shift undo picker detach
```

### 5.1 Picker (`⌂`)

One cell per `$grid` in the open patch, at its index (document order). Cells of playing grids pulse; press one to attach to it. The attached call's line in the editor shows a "▦" badge, so you can see which code the grid is playing. A `$grid` that's in the document but hasn't been evaluated yet shows dim, because it has no module to drive yet.

### 5.2 Steps + Keys (default; Circuit / Push)

- **Rows 0–3:** 64 steps, 16 per row.
- **Rows 4–6:** keyboard, chromatic one octave per row, or degrees in key when `scale` is set.
- **Tap a step:** toggle it. A new step takes the *current note*: the last key pressed, otherwise what this step held before it was turned off (remembered while attached), otherwise the nearest note to its left.
- **Hold step(s) + key(s):** set the pitch. Several keys make `[c3,e3,g3]`.
- **Hold step + tap a later step:** set the length with `_` ties.
- **Hold first step + tap the new last step:** set the sequence length. Steps dropped from the end are remembered while attached, and lengthening brings them back.

### 5.3 Other views

- **Roll [R]** (Launchpad / Push melodic): rows 0–6 are pitches and columns are steps. Notes show with their ties. `−`/`+` change the octave.
- **Lanes [L]** (Circuit drums): every `$grid` in a `group`, one per row, 16 steps each, each lane with its own length.
- **Params [P]** (kria-style pages): each column becomes a bar for one step parameter: ratchet (1–4), probability (8 levels), per-cycle count (`<…>` length).
- **Cycle lens [c1–c4]:** shows and edits the steps of one cycle of `<…>` steps. It follows the playing cycle by default. Tap a cycle to pin it; Shift + a press on a plain step turns it into a per-cycle step.

### 5.4 Other sizes and devices

- **16×16:** 128 steps on rows 0–7, keyboard on rows 8–14.
- **8×8:** pages of 8 steps.
- Rendering produces cell *states* (playing, onset, tail, held, dim, hint). Each device maps them to its own palette: varibright levels 15/11/7/5/2, mono-bright blink patterns, and later RGB on Launchpad and Push over MIDI through the same `GridSurface` interface.

---

## 6. Device layer (`src/main/grid/`)

- **`osc.ts`:** a minimal OSC 1.0 encoder and decoder, hand-written with no dependency.
- **`serialosc.ts`:** discovery on UDP `127.0.0.1:12002` (`/serialosc/list`, `/serialosc/notify`), `/sys/prefix /shoreline`, `/sys/size`, keys from `/shoreline/grid/key`. LEDs go out as `/grid/led/level/map` per changed 8×8 quad.
- **`surface.ts`:** the `GridSurface` interface (size, palette, control layout, keys in, states out).
- **`session.ts`:** attachment, the step model, gestures → steps, the LED frame loop.
- **Settings:** "Grid controllers" shows the serialosc state.
- **IPC:** `GRID_DEVICES`, `GRID_ATTACH`/`GRID_DETACH {moduleId}`, `GRID_STEPS` (main → renderer), `GRID_CONTROLS` (renderer → main: the `$grid` calls in the live document in index order, each with its running module ID if its anchor has one, so the picker sees grids that haven't been evaluated yet).

---

## 7. Bringing existing patterns over

A code action on a `$\`…\`` literal, **"Convert to $grid"**, rewrites `$saw($\`c2 c2 [eb2 c3] g1\`)` as `$saw($grid('c2 _ c2 _ eb2 c3 g1 _', { stepsPerCycle: 8 }))`. It picks the finest resolution any step needs, then flattens:

| From | To |
| --- | --- |
| `[a b]` | sub-steps at the finer resolution |
| `a@3` | `a _ _` |
| `a!3` | `a a a` |
| `a(3,8)` | written out in full |
| `{…}` stacks | separate `$grid` calls |
| `<…>` steps, `*n`, `?` | kept as they are |

It's offered only when the result is the same pattern: same haps over the pattern's whole repeat, checked through the engine. Random choice (`|`), patterns made of patterns (`.trans`, `.scale` of a pattern), interpolations and non-integer subdivisions aren't converted, and the action says why.

---

## 8. Tests

- **Step notation (Rust):** the subset check accepts exactly the grammar of §3. Every accepted string's haps equal `$cycle`'s for the same text as mini-notation at `stepsPerCycle`, so the subset really is mini-notation.
- **Session (TS, pure):** every gesture's output passes the subset check. Toggling on and off returns the same string, and the user's line breaks, rest style and accidentals survive.
- **Live write path (TS):** with an edit elsewhere in the document not yet evaluated, a press changes only the steps literal and `setModuleParam`, and the patch isn't run. Undo reverts the literal and the engine.
- **Convert:** every literal in docs, examples and fixtures either converts to identical haps or is refused with a reason. The number converted is reported (`pnpm grid:coverage`).
- **e2e:** a fake serialosc (UDP in the test) drives presses against the app with `MODULAR_BACKGROUND_LAUNCH=1` and checks the literal, the lock, the picker and the LED frames.
- **Rust live state:** `step`/`cycle` lock-step tests, and the alloc audit (`pnpm build-native-alloc`) with a grid attached.

---

## 9. Open questions

1. **When presses are heard:** immediately, as a slider is (proposed), or quantised to the next step or cycle?
2. **Velocity / accent:** step notation has no velocity, and mini-notation doesn't either. A per-step accent could be a separate `accent` lane in `options`, with its own output.
3. **Default `stepsPerCycle`:** 16 (the hardware convention), or the step count (mini-notation's "the cycle holds them all")?
4. **Experimental:** ship `$grid` marked experimental until its param shape settles.

---

## 10. Phases

1. Step notation in Rust (`Steps` pattern source, subset check), the `$grid` factory, `extractControls` and call-site anchor support, and the live write path driven from a test surface.
2. Literal lock, the serialosc driver, Steps + Keys view, picker, `step`/`cycle` live state.
3. Roll, Lanes, Params, cycle lens, 8×8 and 16×16 layouts.
4. "Convert to $grid".
5. Launchpad and Push over MIDI.

Release note when phase 2 ships (kind `New`): "`$grid('c2 ~ eb2 _')`: a step sequencer you play live from a monome grid. Presses are heard at once and written back into the patch, without re-running it."
