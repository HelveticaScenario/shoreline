# `$grid` — a live step sequencer for monome grid (and friends)

`$grid` is a control, like `$slider`: a sequencer whose steps live in a string in the patch, and which a monome grid plays live. A press on the grid changes the running sequencer at once and overwrites that one string. It never evaluates the patch, so other edits that haven't been applied stay unapplied.

```js
bass:  $saw($grid(`c2 ~ eb2'60 _ g1 ~ c2 c2'40`))
chord: $saw($grid(`[c3,eb3,g3] ~ ~ [bb2,d3,f3]'70`, { lanes: 3 }))
hat:   $noise().amp($perc($grid(`x ~ x'50? x ~ x x*2 ~`)))
empty: $sine($grid())
```

The work comes in two PRs:

- **PR 1, velocity in mini-notation:** a `'` suffix that sets a note's velocity from 0 to 100, played on `$cycle`'s `velocity` output. It's useful on its own, and `$grid` needs it.
- **PR 2 onward, `$grid`** and the monome driver.

---

# Part A — Velocity in mini-notation (PR 1)

## A.1 Syntax

`'` followed by a number from 0 to 100 sets the velocity of everything it follows:

```
c3'80 e3 g3'40          c3 at 80, e3 at 100, g3 at 40
[c3,e3,g3]'60           the whole chord at 60
<c3'90 c3'30>           90 then 30 on alternate cycles
[c3'90 e3]'50           c3 at 90 (the innermost mark wins), e3 at 50
x'50?                   a trigger at 50, played half the time
```

- **A modifier like any other:** `'` goes in an element's modifier chain beside `*`, `/`, `!`, `?` and `@`, and applies to any element: an atom, `[…]`, `<…>` or `{…}`. Modifiers keep applying in the order they're written, so `c'80*2` and `c*2'80` sound the same.
- **The operand:** a plain number (`'80`, `'62.5`). Values outside 0–100 are a parse error with the span of the number. Pattern operands (`'<40 80>`) aren't supported; per-cycle velocity is written per note (`<c'40 c'80>`).
- **A note without a mark is at 100**, so every existing pattern sounds the same.
- **Only on patterns that `$cycle` plays.** In modifier operands (`*<2 3>`, euclid arguments, `.fast` factors) a `'` is a parse error, "velocity isn't allowed in a number operand".

**Quotes.** A `'` can't go unescaped in a single-quoted JS string, so `$('c'80')` is a syntax error. Use a template (`` $`c'80` ``) or double quotes (`$("c'80")`). The DSL docs say so next to the syntax. The existing quick fix that turns `$'…'` into a template keeps working.

## A.2 Engine

| Piece | Change |
| --- | --- |
| `grammar.peggy` | `Velocity = "'" n:Number` as a `Modifier`, with the 0–100 check |
| `MiniAST` (`ast.ts`, `crates/modular_pattern/src/mini/ast.rs`) | new variant `Velocity: [MiniAST, number]` / `Velocity(Box<MiniAST>, f64)`. The `MiniASTF64`/`U32`/`I32` operand trees don't get it |
| `convert.rs` | lowers `Velocity` by mapping the subtree's values with `FromMiniAtom::with_velocity(v / 100)`. The trait's default rejects it, so only `SeqValue` accepts velocity |
| `SeqValue::Voltage` | gains `velocity: f32` (0–1, default 1) |
| Pattern methods | velocity travels with the value, like pitch: `.trans`, `.scale`, `.glide`, `.fast`/`.slow`, `.struct` and `.beat` keep the velocity of the value side |
| `$cycle` | at each note start, a voice's velocity is the `velocity` input (the groove velocity, 0–5 V) × the note's velocity. Unmarked notes give the same output as today |
| `test_parser.rs` | mirrors `'` for the parity fixture (`peggy_parser_parity.json`) |

Multiplying keeps groove accents working on marked notes: `c'50` under a groove accent is half the accented level. The `velocity` output's range stays 0–5.

Highlighting doesn't change. The leaf's span is still the atom (`c3`), so the playing-note highlight doesn't cover the suffix.

## A.3 Docs, tests, release note

- **Docs:** a row in `$cycle`'s mini-notation syntax table, and an example that runs as written:

    ```js
    const mel = $`c3'100 e3'40 g3'70 e3'40`
    out: $saw(mel).amp(mel._velocity)
    ```
- **Tests:**
  - TS parser: the accepted forms, the 0–100 errors, the error in an operand, parity with Rust.
  - `convert.rs`: velocity lands on the right haps, the innermost mark wins, rests carry none.
  - `$cycle`: velocity output with and without marks, under a groove, through `.trans`/`.scale`/`.struct`; the block and sample paths agree.
- **Changelog (`New`):** "Give notes a velocity in mini-notation with `'`: `` $`c3'80 e3'40` `` plays `c3` at 80 and `e3` at 40 out of 100, on `$cycle`'s `velocity` output."

---

# Part B — `$grid`

## 1. Why a control, not a pattern

A `` $`…` `` literal becomes a JavaScript pattern object, which `const`s, `.trans`, interpolation and functions can reshape before any `$cycle` sees it. Its link to the engine only exists when the patch is evaluated. A control has no such gap. The grid writes the string and the engine plays exactly that string.

- **Identity:** call order, like `$cycle`. The n-th `$grid` the patch calls is `$grid-n`. Evaluating carries state across with the similarity remap, as for any module. The ID is what a tab selects (§5.1) and what `setModuleParam` targets.
- **Finding the string in the document:** the factory records the steps argument's span (`__argument_spans`), as `$cycle` does, plus the span of the call's argument list, for a `$grid` with no string yet. The editor's highlighting already keeps such spans as tracked ranges on the model (`moduleStateTracking.ts`), so they follow edits made around them since the last evaluation. Write-back uses those ranges.

## 2. The DSL

```ts
$grid(steps?: string, options?: GridOptions): Collection

interface GridOptions {
    lanes?: number;          // most notes sounding at once (1–16); default 1. Changes only by evaluating
    stepsPerCycle?: number;  // default 16: 16 steps make one cycle, 32 play over two, 8 loop twice per cycle
    group?: string;          // $grids with the same group show as lanes of one page (§5.3)
}
```

- **Returns signals, not a pattern:** `$grid` returns the `$cycle`'s outputs (pitch, `_gate`, `_trig`, `_velocity`, …), so signal chaining works as normal. Pattern methods (`.trans`, `.fast`, `.struct`) aren't available. Each would rebuild the pattern in JavaScript and cut the live link.
- **Empty:** `$grid()` and `` $grid(``) `` are valid and play nothing; options with no steps yet take an empty string, `` $grid(``, { lanes: 2 }) ``. The grid shows them as one empty page of `stepsPerCycle` steps.
- **Literals only:** `steps`, if present, is a string literal or a template with no interpolation, and `options` is an object literal of literals. At evaluation the factory compares the value with the source text at the argument's span and rejects anything else with an error on the argument, so the grid can always write back.
- **`lanes`:** defaults to 1 and sets the `$cycle`'s `lanes` param explicitly, so it isn't worked out from the pattern. It decides how many voices, and so output lanes, the sequencer has. Lane count is patch structure, so it changes only when the patch is evaluated, never from the grid.
- **A string needing more lanes than set is an error.** At evaluation, Rust's `$cycle` param validator checks a `Steps` payload's polyphony from its baked haps, the same sweep `seq_derive_lane_count` does. That covers every cycle of `<…>` steps, and counts a chord symbol's tones (`c3:M7` needs 4). If any step sounds more notes than `lanes`, the patch is refused with an error on that step's span: "`[c3,e3,g3]` plays 3 notes at once but this `$grid` has 1 lane: set `{ lanes: 3 }`". Ties and ratchets never overlap a step's notes with another step's, so the count is per step. The grid never writes such a string (§5.2), so the error only ever comes from text typed by hand or a lowered `lanes`.

**Engine.** `$grid` is a `$cycle` with a new pattern source kind:

```rust
// crates/modular_mod_core/src/seq/seq_value.rs
pub enum SeqPatternSource { …, Steps(StepPatternPayload) }

pub struct StepPatternPayload {
    pub ast: MiniAST,          // the steps, parsed TS-side like every pattern
    pub source: String,
    pub all_spans: Vec<(usize, usize)>,
    pub steps_per_cycle: u32,
}
```

Parsing stays where all mini-notation parsing is, on the TS side (`src/main/dsl/miniNotation`), at evaluation in the factory and live in the grid session in main. Rust lowers a `Steps` payload of n steps to `[s₀ … sₙ₋₁]` stretched to `n / steps_per_cycle` cycles, and lowers an empty one to silence. Because the payload carries `source` and `all_spans` like any pattern, the editor's playing-step highlight works on `$grid` strings with no extra code.

## 3. Step notation

The steps are written in a strict subset of mini-notation: one space-separated step per grid column. Every step string is valid mini-notation, and plays as `$cycle` would play it stretched to `stepsPerCycle`.

| Step | Meaning | Grid |
| --- | --- | --- |
| `c3`, `eb`, `x` | a note, or a bare trigger | onset at that pitch |
| `c3:M7` | a chord symbol; its tones count against `lanes` | root + chord tones |
| `[c3,e3,g3]` | notes together; more than `lanes` is an error | several pitches in one column |
| `~` | rest | empty |
| `_` | tie: the previous step holds through this one | tail cell |
| `s'80` | velocity (Part A) | brightness of the onset; Params page |
| `s*2`, `s*3`, `s*4` | ratchet | Params page |
| `s?`, `s?0.25` | probability | dim / flicker; Params page |
| `<s s …>` | the step per cycle: `<c3 ~>` plays every other cycle | per-cycle step; cycle lens |

- **Canonical order** when the grid writes a step: `<…>`, then `'`, then `*`, then `?` (`<c3 eb3>'70*2?0.5`). By hand, any order mini-notation accepts is fine.
- **Ties:** a tie can't follow a rest.
- **Numbers:** `0`, `60` and other numbers typed by hand play as `$cycle` plays them, and the grid shows them at that pitch. The grid itself writes notes.
- **Left out:** `[a b]` subdivisions (use more steps per cycle), `@`, `!`, `|`, euclid, `{…}`, `/`, `.` feet and top-level `,`. The factory reports each one as an error that names the step-notation way to write it, e.g. "`c(3,8)` isn't step notation: write it out as `c ~ ~ c ~ ~ c ~`".

**Writing back.** The grid prints the whole steps string. It keeps the layout the string had, where it can: the same steps per line, the rest spelling (`~` or `-`), the accidental spelling, and octaves left out if every note left them out. A string the grid creates is a template literal (`` `…` ``), so a `'` never needs escaping. If an existing `'…'` string would gain a `'`, the grid turns it into a template.

## 4. Live behaviour

### 4.1 A press

1. **Engine:** the grid session (`src/main/grid/session.ts`, main process) updates its step model, parses the new string, and calls `synth.setModuleParam(moduleId, '$cycle', params)`. That rebuilds the module and swaps it in with `transfer_state_from`, the same path a module takes in an immediate patch update. So a step change is heard exactly as an immediate update changing that pattern would be: notes, voices and position carry over, and new steps play from the next query. A test (§7) holds the two paths to the same output.
2. **Text:** it sends `GRID_STEPS {moduleId, text}` to the renderer.
3. **Renderer:** it overwrites the steps argument's tracked range with `text`, whatever the range holds now. If the call has no arguments, it inserts the string: `$grid()` → ``$grid(`c3 ~ …`)``. One gesture (a tap, or a held step with its keys) is one undo step, through the panel `EditGesture` path. Nothing else in the document changes or runs.
4. **Range gone:** if the call has been deleted since evaluation, there's nothing to write into. The press still changes the engine until the next evaluation.

Text typed by hand in a `$grid` string applies on the next evaluation, like any literal. The next press overwrites it.

**Undo** from the editor reverts the string. The renderer then pushes the reverted text through the same `setModuleParam` path, and the grid redraws from it, as a slider jumps back after an undo.

### 4.2 Patch evaluation

After a run, every tab re-reads its steps from the patch: what the grid last wrote, unless the string was edited by hand. `lanes` and `stepsPerCycle` changes take effect here. The selected tab stays selected; if the patch no longer has its ID, the selection moves to the nearest remaining tab. Tabs appear and disappear as evaluation adds and removes `$grid` calls.

### 4.3 Lights

- **Live state:** the `$cycle` live state gains `step: u32` and `cycle: u32`, the step index and cycle count of the last query. They're written on the audio thread into the existing `Copy` highlight slot, with no allocation.
- **Polling:** a narrow N-API getter, `getGridState(moduleIds) → Uint32Array`, gives main the playing step of every `$grid` once per LED frame (≤ 60 fps): the selected one for its cursor, the others for their tab flashes.
- **Accuracy:** because the cursor comes from the engine, it moves over rests and follows groove and swing exactly.

## 5. On the grid (monome 128, 16×8)

The bottom two rows are the same on every view: controls on row 6 and tabs on row 7.

```
rows 0–3  view area (steps, roll, lanes, params)
rows 4–5  keyboard (Steps view) / more view area (other views)
row 6:  [S][R][L][P] [◀][▶][−][+]  [c1][c2][c3][c4]  [⇧][↶][ ][ ]
         views         page  octave  cycle lens       shift undo
row 7:  [$grid-0][$grid-1][$grid-2] …                  tabs, one per $grid in call order
```

### 5.1 Tabs (row 7)

One tab per `$grid` in the running patch, in call order, so tab n is `$grid-n`. One tab is always selected while the patch has a `$grid`.

- **Selecting:** tap a tab to control that `$grid`. The view area, keyboard and cycle lens switch to it at once. The held step, current note, current velocity and recall memory are kept per tab, so switching back finds it as you left it.
- **More than 16 `$grid`s:** hold ⇧ and the tab row shows tabs 17–32 (and so on).
- **Editor:** the selected `$grid`'s call shows a "▦" badge in the gutter, so you can see which code the grid is playing.

| Tab state | Varibright | Mono-bright |
| --- | --- | --- |
| Selected | 15 | on |
| Not selected | 4 | off |
| Not selected, on each of its triggers | flashes 4 → 9 | blinks |
| No `$grid` at this position | 0 | off |

### 5.2 Steps + Keys (default; Circuit / Push)

- **Layout:** rows 0–3 hold 64 steps, 16 per row. Rows 4–5 are a chromatic keyboard, one octave per row, moved with `−`/`+`.
- **Tap a step:** toggle it. A new step gets the *current note* at the *current velocity*.
    - The current note is the last key pressed, otherwise what this step held before it was turned off (remembered for the session), otherwise the nearest note to its left.
    - The current velocity is the last one set on the Params page, otherwise 100.
- **Hold step(s) + key(s):** set the notes. Several keys make `[c3,e3,g3]`, up to `lanes`; past that, each new key replaces the oldest key held. With `lanes: 1`, the default, the keys pick one note. A chord symbol step with more tones than `lanes` can't be entered from the grid.
- **Hold step + tap a later step:** set the length with `_` ties.
- **Hold first step + tap the new last step:** set the sequence length. Steps dropped from the end are remembered for the session, and lengthening brings them back.
- **Empty `$grid`:** shows `stepsPerCycle` empty steps. The first press writes the whole page (`~` for the other steps), so the length is in the text.
- **Onset brightness** follows the step's velocity (varibright 6–11). Chord tones of `c3:M7` show mid-level on the keyboard while the step is held.

### 5.3 Other views

- **Roll [R]** (Launchpad / Push melodic): rows 0–5 are pitches and columns are steps. Notes show with their ties. `−`/`+` change the octave.
- **Lanes [L]** (Circuit drums): the selected `$grid` and every other `$grid` with the same `group` string, in call order, one per row (up to 6), 16 steps each, each with its own length. A `$grid` with no `group` shows alone. `group` is only a name the grid matches on: it has no tie to `$cGroup` and doesn't change the sound.
- **Params [P]** (kria-style pages): hold P and tap a column to choose a page. Each step's column becomes a bar on rows 0–5. Tapping a row sets the value; tapping the lit top of a bar resets it to the default, which writes no suffix.

    | Page | Bar rows (bottom → top) | Default |
    | --- | --- | --- |
    | Velocity | 25 · 40 · 55 · 70 · 85 · 100 | 100 |
    | Ratchet | 1 · 2 · 3 · 4 | 1 |
    | Probability | 1/6 … 6/6 | 6/6 |
    | Per-cycle count | 1–6 (`<…>` length) | 1 |

- **Cycle lens [c1–c4]:** shows and edits the steps of one cycle of `<…>` steps. It follows the playing cycle by default; tap a cycle to pin it. ⇧ + a press on a plain step makes it a per-cycle step.

### 5.4 Other sizes and devices

- **16×16:** 128 steps on rows 0–7, keyboard on rows 8–13, controls on row 14, tabs on row 15.
- **8×8:** 32 steps on rows 0–3 in pages, keyboard on rows 4–5, controls in two layers behind ⇧ on row 6, and 8 tabs on row 7 (⇧ pages them).
- **Rendering:** views produce cell *states* (playing, onset, tail, held, dim, hint). Each device maps them to its palette: varibright levels, mono-bright blink patterns, and later RGB on Launchpad and Push over MIDI through the same `GridSurface` interface.

## 6. Device layer (`src/main/grid/`)

- **`osc.ts`:** a minimal OSC 1.0 encoder and decoder, hand-written with no dependency.
- **`serialosc.ts`:** discovery on UDP `127.0.0.1:12002` (`/serialosc/list`, `/serialosc/notify`), `/sys/prefix /shoreline`, `/sys/size`, keys from `/shoreline/grid/key`. LEDs go out as `/grid/led/level/map` per changed 8×8 quad.
- **`surface.ts`:** the `GridSurface` interface (size, palette, control layout, keys in, states out).
- **`session.ts`:** the tabs and the selected `$grid`, a step model per tab, gestures → steps, the LED frame loop.
- **Settings:** "Grid controllers" shows the serialosc state.
- **IPC:**
    - `GRID_DEVICES` (main → renderer).
    - `GRID_SELECTED {moduleId}` (main → renderer: moves the badge).
    - `GRID_STEPS {moduleId, text}` (main → renderer).
    - `GRID_REVERTED {moduleId, text}` (renderer → main, after an editor undo).

    Main knows every `$grid` from the applied patch graph, so the tabs need nothing else from the renderer.

## 7. Tests

- **Step notation (TS):** the subset check accepts exactly §3. For every accepted string, the `Steps` payload's haps equal `$cycle`'s haps for the same text stretched to `stepsPerCycle`, so the subset really is mini-notation. Empty and absent strings play nothing.
- **Lane check (Rust):** a string needing more lanes than set is refused with the offending step's span: plain chords, chord symbols, and a chord in one cycle of a `<…>` step. A string that fits exactly passes, and the default is 1 lane.
- **Same as a patch update (Rust):** a `$cycle` changed through `setModuleParam` and the same `$cycle` changed by an immediate patch update render the same samples across the change.
- **Session (TS, pure):**
    - Every gesture's output passes the subset check and the lane check.
    - Toggling on and off returns the same string.
    - Line breaks, rest style and accidentals survive.
    - A string that gains a `'` is never left single-quoted.
- **Write path (TS):**
    - With an edit elsewhere in the document not yet evaluated, a press changes only the steps string and the engine, and the patch isn't run.
    - A string edited by hand is overwritten.
    - `$grid()` gains a string, and an empty string is filled.
    - Undo reverts both the string and the engine.
- **e2e:** a fake serialosc (UDP in the test) drives presses against the app with `MODULAR_BACKGROUND_LAUNCH=1`, and checks the string, tab switching and the LED frames.
- **Rust live state:** `step`/`cycle` lock-step tests, and the alloc audit (`pnpm build-native-alloc`) with a grid connected.

## 8. Experimental

`$grid` ships experimental. Its param shape (`lanes`, `stepsPerCycle`, `group`), step notation and grid layout aren't settled, and scale mode is still to come. It's a module the DSL builds, so its docs entry in `src/shared/dsl/dslModuleDocs.ts` carries the flag: `FunctionDoc` gains `experimental`, passed through to the `ReferenceEntry` field the hover, completion and Docs panel already read. Changes to its API or sound after release are changelog kind `Breaking`, per the experimental rules, and it shows in `pnpm experimental:report`.

## 9. Phases

1. **PR 1:** velocity `'` in mini-notation (Part A).
2. **`$grid` core:** the `Steps` pattern source, the factory with `lanes` and `stepsPerCycle`, and the live write path, all driven from a test surface.
3. **monome:** the serialosc driver, Steps + Keys view, tab row, `step`/`cycle` live state.
4. **Depth:** Roll, Lanes, Params, cycle lens, 8×8 and 16×16 layouts.

Later updates: scale mode (degrees and an in-key keyboard), "Convert to `$grid`" for existing patterns, an optional read-only lock on the selected string, and Launchpad and Push over MIDI.

Release note when phase 3 ships (kind `New`): "`` $grid(`c2 ~ eb2 _`) `` (experimental): a step sequencer you play live from a monome grid. Presses are heard at once and written into the patch, without re-running it."
