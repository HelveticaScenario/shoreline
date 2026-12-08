# Grid Pattern Takeover — Design

A monome grid (and later a Launchpad or Push) takes over one mini-notation literal in the patch. While the takeover is active, the literal is read-only in the editor and the grid is its step sequencer. Every press on the grid rewrites the literal's text and reaches the running `$cycle` at once. The grid shows the pattern playing: playing steps light up and a cursor sweeps through the cycle.

The goal is for as many existing patterns as possible to open on the grid unchanged. They also need to come back out as text a person would have written.

---

## 1. Principles

1. **The text is the truth.** The grid is a projection of the literal, never a second store. Every grid gesture is a text edit on the literal, and the projection is rebuilt from the new text. Nothing about the pattern lives only on the grid. (The one exception is a takeover's *recall memory*, §6.6. It is a convenience that never changes what plays.)
2. **Minimal edits.** A gesture changes the fewest tokens it can. Tokens it doesn't touch keep their spelling, spacing, line breaks, rest style (`~` or `-`), accidental style (`#`/`b`/`s`/`f`) and octave style.
3. **Show everything, edit what maps.** Every pattern projects, and every leaf that plays lights up when it plays. A construct the grid can't edit directly shows as a *locked* cell, and its parameters are still edited on a param page. Changing its hits means an explicit *bake* (§5.3).
4. **What you see is one cycle.** The grid always shows the slots of one concrete cycle, either the one playing (follow) or a pinned one. An edit always means "change what plays at this slot in the cycle shown", with the least structural change.
5. **Semantic rendering.** Views produce cell *states* (onset, tail, playing, locked, …), not LED levels. Each device maps states to its own palette, so monome varibright, mono-bright, and RGB pads share every view.

---

## 2. What the codebase already gives us

| Need | Existing piece |
| --- | --- |
| Parse a literal with spans | `parseMini` (`src/main/dsl/miniNotation/grammar.peggy`). Leaves (`Pure`, `Rest`, `List`) carry spans. Containers don't yet (§4.1). |
| Know which leaf is playing | `$cycle` publishes active leaf spans per source (`crates/modular_mod_core/src/seq/highlight.rs`, `SeqHighlightState`), polled by `moduleStateTracking.ts` |
| Track a text range through edits | Model decorations with stickiness (`src/renderer/app/modelAnchors.ts`) |
| Push a new pattern without re-running the patch | `synth.setModuleParam(id, '$cycle', params)` rebuilds the module and refreshes its highlight meta (`crates/modular/src/lib.rs`) |
| One gesture = one undo step | `EditGesture` / panel `codeWriter.ts` |
| Transport position | `synth.getTransportState()` |

What's new: a span-complete parse with a printer (CST), the projection and edit model, a read-only region in the editor, a per-source playhead position from Rust, and a serialosc driver.

---

## 3. Architecture

```mermaid
flowchart LR
    subgraph Main
        OSC[serialosc driver\nsrc/main/grid/serialosc.ts]
        Surf[GridSurface\nkeys in · cell states out]
        Sess[TakeoverSession\nsrc/main/grid/takeover.ts]
        Model[Projection + Edits\nsrc/shared/grid/ — pure]
        Synth[(synth N-API)]
    end
    subgraph Renderer
        Lock[Locked literal\nread-only + decoration]
        Monaco[(Monaco model)]
    end
    OSC <--> Surf <--> Sess
    Sess --> Model
    Sess -- "GRID_EDIT {from, to}" --> Lock
    Lock -- "applied {text, span}" --> Sess
    Lock --> Monaco
    Sess -- setModuleParam --> Synth
    Synth -- "cycle highlight + position (60 Hz)" --> Sess
```

- **`src/shared/grid/`** is pure and device-agnostic, with no Electron or Monaco: CST → `GridModel` projection, gesture → new literal text, `GridModel` + playhead → cell states. Nearly all the tests target this layer.
- **Main** owns the device I/O, the LED frame loop and playhead polling, so the LEDs never wait on the renderer.
- **Renderer** owns the document. The main process never edits text itself. It proposes `{from, to}`, and the renderer applies it only if the locked range still reads `from`.

### 3.1 Edit round trip

1. A key press reaches `TakeoverSession`. It computes the new literal `T'` from the current `T` and the gesture, and lights the result on the grid straight away (optimistic).
2. Main sends `GRID_EDIT {takeoverId, from: T, to: T', gestureId}`.
3. The renderer checks that the locked range reads `T`, applies the edit with `pushEditOperations` (one undo stop per gesture; a held-step gesture is one gesture), and reads the range's current document offsets from its decoration. It replies `{ok, text, span}`.
4. Main builds the new `ParsedPattern` with `argument_span = span`. The span is current even after the user has typed above the literal, which keeps highlight anchors right. Main splices it into every `$cycle` whose last-applied params contain this literal, which covers a `const` pattern feeding several cycles or a chained `.trans` source. It then calls `setModuleParam` for each.
5. If the renderer replies `ok: false` (the text changed under us), main re-reads the text and re-projects. The gesture is dropped.

The swap lands immediately, the same way evaluating a patch does. Quantising to the next cycle is an option (§9).

### 3.2 Text changes that don't come from the grid

The literal can still change without the grid: editor undo/redo with the cursor elsewhere, or a Find/Replace. The renderer watches `onDidChangeModelContent` for changes inside the locked range that it didn't make itself and sends `GRID_TEXT {text, span}`. Main re-projects and pushes the new pattern to the engine. So Ctrl+Z in the editor undoes grid edits, and the grid follows.

Re-evaluating the whole patch keeps the takeover. After each run, main re-resolves which `$cycle`s carry the literal by matching `argument_span` against the locked range.

---

## 4. Projection model

### 4.1 CST: every node gets a span

The wire AST only gives spans to leaves. The grid needs spans on containers too (`[…]`, `<…>`, `{…}`, weights, modifier sigils and operands) so it can splice minimal edits. Add a CST mode to the same peggy grammar: the actions attach `span` to every node, and the wire `MiniAST` is the CST with those spans stripped. That keeps a single grammar, and `MiniAST` doesn't change.

`printMini(cst)` prints a tree. For subtrees that weren't edited, it reproduces the original text byte for byte (it copies source slices). For new subtrees, it prints canonically (single spaces, the pattern's dominant rest and accidental style). Invariant, checked over every pattern in the repo: `printMini(parseCst(s)) === s`.

### 4.2 GridModel

```ts
interface GridModel {
    lanes: Lane[];           // one per top-level stack voice / polymeter child
    cycleLength: number;     // cycles until the whole pattern repeats (LCM of <…> lengths, capped)
    pitchSpace: PitchSpace;  // chromatic notes | scale degrees | integers | trigger-only
}
interface Lane {
    slotsPerCycle: number;   // resolution of the current zoom (§5.2)
    length: number;          // slots before the lane loops (polymeter)
    cells(cycle: number): Cell[];   // the concrete slots of one cycle
}
interface Cell {
    onsets: Onset[];         // zero (rest/tail), one, or several (chord / stack)
    tailOf?: Onset;          // held from an earlier slot (@n / _)
    origin: CstPath;         // the CST node this slot came from: what an edit rewrites
    editability: 'direct' | 'linked' | 'param' | 'locked';
    flags: { ratchet?: number; probability?: number; choice?: number; alternates?: number };
}
```

`origin` is the key to minimal edits. Each slot remembers which CST node it came from and which alternative in which cycle, so an edit rewrites exactly that node.

---

## 5. Mapping mini-notation to the grid

The vocabulary comes from the reference devices. Steps with gate length come from Push and Circuit. Steps on top with a keyboard below come from Circuit and Push. Pages are Push's 32/64-step pages and Circuit's. Trig conditions, probability and ratchets are the Elektron vocabulary that Push 3 and Launchpad Pro have adopted. Per-parameter pages and per-lane loop lengths come from kria, the monome reference sequencer.

### 5.1 Construct table

| Mini-notation | On the grid | Editing |
| --- | --- | --- |
| `c3`, `eb`, `4`, `x` | A lit step (rhythm) or a lit pitch at the step (melody) | **Direct.** Toggle, move pitch, set length |
| `~` / `-` | Empty step | Toggle on writes the *current note* (§6.2) |
| `a b c` | Steps along X | Direct |
| `a@3`, `a _ _` | Onset + tail (gate length, Push/Circuit) | Hold step, tap a later step to set length. Rewrites the weight in the user's style (`@n` vs `_`) |
| `[a b]` | Subdivided step: at the base zoom one cell with a *split* mark; at a finer zoom, its sub-slots inline | Zoom in (§5.2) and edit directly |
| `a . b c` (feet) | Same as `[a] [b c]` | Direct |
| `a*3` (atom) | **Ratchet** 3 (Elektron/Push 3): one step, ratchet flag | Ratchet param page. At fine zoom each sub-hit is *linked* |
| `[a b]*2` | Two *linked* copies of `[a b]` | Editing either copy edits the shared source; Shift-edit unlinks (expands the text) |
| `a!3`, `a!` | Three *linked* steps | As above |
| `<a b c>` (at a step) | A **trig condition** over cycles: the step shows what plays in the cycle shown; `<a ~>` reads as "1:2" | Edits change the alternative of the cycle shown. Shift-edit on a plain step makes it per-cycle: `a` → `<a b>` over the lens length |
| `<…>` at the top level | **Pages = cycles** (pattern chain): each element is one cycle's page | Cycle lens (§6.4) |
| `[…]/n` (whole pattern) | An n-cycle pattern: n pages of its steps | Same as above; extending the pattern writes this form (§6.5) |
| `a?`, `a?0.3` | **Probability** step: dimmer, and flickers when skipped | Probability page (8 levels: 12.5% … 100%; 100% removes `?`) |
| `a \| b \| c` | **Random choice:** the alternatives show dim, the one picked shows bright | Hold step: alternatives light on the keyboard; tap to add or remove alternatives |
| `a, b` (top level) | **Lanes:** one row per voice (Circuit drum lanes) | Each lane edits as its own sequence |
| `[c3, e3, g3]` | **Chord at a step:** several lit pitches in one column (Push) | Hold step + tap keys to add/remove notes |
| `c3:M7`, `eb:m7^1` | Chord-symbol step: root bright, chord tones mid | Hold step + key moves the root; chord page picks the symbol (M, m, 7, M7, m7, 9, sus2, sus4, dim, aug …) and keeps any voicing suffix (`^1`) |
| `{a b c}`, `{a b, c d e}%4` | **Lanes with their own loop length** (kria / Circuit per-lane length) | Hold the lane's first step + tap a step to set its length |
| `a(3,8,2)` | **Euclidean step:** generated hits shown at fine zoom, locked | Euclid page: pulses / steps / rotation as bar rows. Shift-press a hit to **bake** it into an explicit `[a ~ ~ a …]` |
| `a/2` (one step), `c*<2 3>` | The step plays as the engine says; flags show per cycle | **Param:** the factor sits on the param page; operand patterns follow the cycle lens |
| `2+`, `4--` (scale patterns) | The degree's row, with an *altered* mark | Nudge gesture (§6.3) changes the `+`/`-` marks |
| `440hz`, `0.25`, `d(dorian)` | Lit step at a fixed "value" row | **Toggle only:** off writes a rest and on restores the exact text (recall memory) |
| `${expr}` in a template | **Locked** cells (blinking-dim); plays and lights as usual | None. Tokens around it stay editable |

### 5.2 Resolution and zoom

Mini-notation divides a *fixed* cycle. A hardware sequencer adds fixed-length steps. The base zoom bridges the two: **slots per cycle = the sum of the top-level weights**, so `c ~ c ~` is 4 slots and `c@3 e` is 4 slots. Zoom multiplies the resolution by a factor that some subdivision needs: the views offer the LCM of the visible subdivisions, capped to fit the page. `c2 c2 [eb2 c3] g1` is 4 slots at base and 8 at ×2, where `eb2` and `c3` each get their own slot.

An edit that falls *inside* one CST node's span of slots splits that node with the least structure it needs:

- **Inside a weighted entry:** split the weight within the same sequence. Turning on slot 1 of `c@3` gives `c c@2`. Turning it off again merges back to `c@3`.
- **Inside a weight-1 entry:** bracket it. Turning on the second half of `c` at ×2 gives `[c c]`. Undoing that turns `[c ~]` back into `c`.
- **Normalisation applies only to nodes the gesture created:** `[a]` → `a`, `[~ ~]` → `~`, `a@1` → `a`. The user's own redundant structure is never rewritten.

These rules make toggle on/off an involution, so the text comes back exactly. The property tests check this (§8).

### 5.3 Bake

Bake turns generated structure into an explicit sequence of the same sound, so it can be edited directly: euclid → `[a ~ ~ a ~ ~ a ~]`, `a*3` → `[a a a]`, `a!3` → `a a a`, `[x y]*2` → `[x y] [x y]`. Bake is always a deliberate Shift gesture with its own undo step. It never happens as a side effect of an ordinary press.

---

## 6. Views and gestures (monome 128 — 16×8)

Row 7 is the control row on every view: monome has no side buttons, and on Launchpad and Push the same functions move to their side and top buttons.

```
row 7:  [S][K][R][P] [◀][▶][−][+]  [c1][c2][c3][c4]  [⇧][↶][●][✕]
         views         page  zoom/oct  cycle lens       shift undo bake release
```

### 6.1 Steps + Keys (default; Circuit / Push split layout)

```
rows 0–3  timeline: 64 slots, 16 per row (a 16-slot pattern uses row 0; longer ones wrap)
rows 4–6  keyboard: 3 rows × 16 (chromatic, one octave per row; or in-key degrees if a scale is known)
row 7     controls
```

- **Tap a step:** toggle it. When it turns on, it gets the *current note*.
- **Tap a key:** set the *current note* (for later steps). If steps are held, set their pitch instead.
- **Hold step(s) + key(s):** the held steps get exactly the held keys. Several keys make a chord `[c3,e3,g3]`. Holding several steps edits them all (Push).
- **Hold step + tap a later step in the same row:** set the length (`@n` / `_`).
- **Hold step:** the keyboard shows its pitches, alternatives (`|`) and chord tones.

### 6.2 Current note

When a step turns on, it uses the first of these that applies: the key last pressed; the value this step had before it was turned off (recall memory); the nearest onset to the left; the pattern's most common value. In a trigger-only (`x`) or rhythm lane it writes the lane's single value.

### 6.3 Roll (Launchpad / Push 64-pad melodic)

Rows 0–6 are pitches (chromatic or in-key) and columns are slots. A note is a bright onset followed by mid-level tail cells. `−`/`+` scroll octaves, and ◀/▶ page through time. Hold a note + tap a cell in the same column a row up or down to nudge the pitch. In a scale pattern, Shift+nudge changes the `+`/`-` alteration instead of the degree.

### 6.4 Lanes (Circuit drums / Launchpad sequencer)

One row per stack voice or polymeter child (up to 7 lanes), with 16 slots per row. A single-voice pattern shows one lane, and every slot in that lane shows on/off. This is the natural view for rhythm patterns (`x ~ x ~`, `c ~ ~ c`). Hold a lane's first step + tap a step to set the loop length (polymeter).

### 6.5 Params (kria-style pages)

Hold [P] and tap one of rows 0–6 to choose a parameter. Each column then becomes a bar graph of that parameter per step: **length** (weight), **ratchet** (`*n` on an atom), **probability** (`?p`), **repeat** (`!n`), **alternates** (`<…>` length), **euclid** (pulses/steps/rotation, on held steps), **chord** (symbol list). Tap a row to set the value; tap the bottom row to clear it.

### 6.6 Cycle lens, pages and length

- **Cycle lens** (c1–c4 + page): a cell per cycle up to `cycleLength`. The playing cycle is bright. Tapping one pins the view to that cycle; tapping it again returns to follow. Edits always act on the cycle shown (principle 4).
- **Pattern length:** hold the first slot and tap the new last slot.
    - **Fit** (default): the cycle stays one cycle and the steps get shorter, the mini-notation way (`a b c` → `a b c ~`).
    - **Extend** (Shift): the step duration stays fixed and the pattern grows past one cycle, Circuit-style. It is written `[a b c d e f g h]/2`, or, if the pattern already uses top-level `<…>` pages, as another page.
    - Shortening drops the trailing steps from the text. They stay in **recall memory** for the life of the takeover, so lengthening again brings them back.

### 6.7 Other grid sizes

- **256 (16×16):** timeline on rows 0–7 (128 slots), keyboard on rows 8–14, controls on row 15.
- **64 (8×8):** pages of 8 slots, timeline on rows 0–3, keyboard on rows 4–6. The control row splits into two layers behind Shift.

### 6.8 Cell states → monome levels

| State | Varibright | Mono-bright |
| --- | --- | --- |
| Playing now | 15 | on |
| Onset | 11 | on |
| Selected / held | 13 | on |
| Tail (held note), chord tone | 7 | on |
| Linked copy, other-cycle alternative, probability < 1 | 5 | blink slow |
| Locked | 4 (blinks to 2) | blink fast |
| Structure hints: beat every 4, split mark, page edge, cursor column over rests | 2–3 | off |
| Empty | 0 | off |

The playing state comes from the `$cycle`'s active spans, so a lit step is exactly the leaf the editor is highlighting. The cursor column also moves across rests, which have no hap, so it comes from the source's playhead position (§7.2).

---

## 7. Engine, editor and device pieces

### 7.1 Read-only literal (renderer, `src/renderer/grid/lockedLiteral.ts`)

- A tracked decoration (`NeverGrowsWhenTypingAtEdges`) covers the literal's *content*: the text between the quotes, not the quotes or any chained methods. It carries the class `grid-takeover` (a border and tint) and a "▦ grid" badge.
- `onDidChangeCursorSelection`: while any selection intersects the content, `updateOptions({ readOnly: true, readOnlyMessage: "Played from the grid — release it on the grid or with ✕" })`. Strict intersection, so typing right before or after the literal still works.
- **Format Document and the language server's code actions:** edits that intersect a locked range are dropped before they are applied, and the rest still apply. Prettier doesn't rewrite template contents, but requoting `"…"` into a template would move the quotes. In that case, re-anchor to the content.
- **Other programmatic edits** (panels, refactors) go through a shared `lockedRanges` guard. It refuses an edit that intersects a locked range, so nothing slips past `readOnly`.
- Takeovers are per session and never saved in the file. Closing the buffer releases the takeover.

**Starting a takeover:** a gutter glyph or CodeLens "▦ Take over with grid" on every pattern literal while a grid is connected, or a command palette entry at the cursor. On the grid itself, with no takeover active, a **picker** lights one cell per pattern literal in the running patch, in document order. Cells of playing patterns pulse; press one to take it over. ✕ held for 0.5 s releases the takeover.

### 7.2 Playhead from the engine (Rust)

Add `positions: [f64; MAX_SEQ_SOURCES]` to `SeqHighlightState`: each source's last query time in *that source's own cycles*, after `fast`/`slow`/ribbon. The struct stays `Copy` with no allocation, so the audio-thread rules hold. From that position the grid gets the cursor column and the cycle index for follow mode, with the transforms already applied.

Polling every module state at 60 Hz would build JSON for the whole patch. Add a narrow N-API getter instead: `getCycleHighlight(moduleId) → { spans: Uint32Array, positions: Float64Array }`. Main calls it once per LED frame for the module or modules taken over.

### 7.3 serialosc driver (`src/main/grid/`)

- `osc.ts`: a minimal OSC 1.0 encoder and decoder (`i`, `s`, `f`, int blobs) written by hand, about 150 lines with no dependency.
- `serialosc.ts`: discovery over UDP `127.0.0.1:12002` (`/serialosc/list`, `/serialosc/notify` for hotplug). Per device it sends `/sys/host`, `/sys/port` and `/sys/prefix /shoreline`, and reads `/sys/size` and `/sys/rotation`. Keys come in as `/shoreline/grid/key x y s`.
- LED output: one frame loop at ≤ 60 fps. Each 8×8 quad is diffed against the last frame sent, and only changed quads go out as `/grid/led/level/map x y l×64` (or `/grid/led/map` on mono-bright grids).
- `GridSurface` interface: `{ width, height, palette: 'mono' | 'varibright' | 'rgb', controls: ControlLayout, onKey, render(states) }`. Launchpad Pro/X/Mini and Push 2/3 implement the same interface later over MIDI (programmer/user mode), with the control row mapped to their side buttons.
- Settings: "Grid controllers → monome (serialosc)" is on by default and shows the grid connection state. If serialosc isn't running, the setting says so and links to monome's install page.

### 7.4 IPC (`src/shared/ipcTypes.ts`)

`GRID_DEVICES` (main → renderer: what's connected), `GRID_TAKEOVER_START {bufferId, span}`, `GRID_TAKEOVER_END`, `GRID_EDIT` / `GRID_EDIT_RESULT` (§3.1), `GRID_TEXT` (§3.2).

---

## 8. Coverage and tests

**Coverage report** (`pnpm grid:coverage`): projects every mini-notation literal found in module docs, global docs, examples and test fixtures, and reports how many fall in each tier.

| Tier | Meaning | Constructs |
| --- | --- | --- |
| 1 | Everything editable directly | atoms, rests, sequences, weights/`_`, `[…]`, feet, `<…>`, `!`, `*n` on atoms, `?`, `,` stacks, chords (both kinds), `{…}` polymeter, `[…]/n` pages, degrees and alterations |
| 2 | Plays and lights; some nodes param-only or need a bake | euclid, `\|` choice, `/n` on a step, pattern-valued operands (`c*<2 3>`), Hz/decimal values |
| 3 | Partly locked | template interpolations |

Going by the literals in the repo today (`c2 c2 [eb2 c3] g1`, `<c3:M7 a2:m7 d3:m9 g2:7^1>`, `c3 [eb3 g3] <bb3 f3> ~`, `c2(3,8) [g2 c3](5,8,2)`, `c4 [eb4|g4|bb4] f4? [g4|c5]`, …), the large majority are Tier 1, and every one projects and lights. The report makes this a tracked number rather than an estimate.

**Pure tests** (`src/shared/grid/__tests__`, vitest):
- **CST round trip:** `printMini(parseCst(s)) === s` for every literal in the coverage corpus.
- **Every edit parses:** every gesture's output goes through `parseMini`.
- **Edits mean what they say:** query the edited pattern's haps through N-API and check they equal the original's haps with exactly the intended change (an onset added, removed, moved or lengthened) in the cycle shown, and nothing else.
- **Involutions:** toggling on and off, length out and back, and link/unlink-free edits return the original text byte for byte.
- **Style preservation:** rests, accidentals and octave elision follow the pattern's own style.

**Integration:** a fake serialosc (a UDP server in the test) drives key presses against the real app with `MODULAR_BACKGROUND_LAUNCH=1`. The e2e tests assert the literal's text, that it is read-only (typing inside it is refused, typing next to it works), that Format Document leaves it alone, that undo works from both the editor and the grid, and that LED frames carry the playing state.

**Rust:** a `positions` lock-step test beside `highlight.rs`, and the audio-thread alloc audit (`pnpm build-native-alloc`) with a takeover running.

---

## 9. Open questions

1. **When edits are heard:** immediately (proposed, matches typing + evaluate), or quantised to the next cycle or beat? A per-takeover toggle on the control row would make either possible.
2. **Audition:** pressing a key could sound the note through the pattern's voice. That needs a way to inject a one-off hap into a running `$cycle`. It isn't in scope here, but it is worth having later.
3. **Default length mode:** *fit* (the mini-notation way) or *extend* (the hardware way)? The proposal is fit, with extend on Shift.
4. **Several grids:** one takeover per device is supported naturally. Should two devices be able to share one pattern, for example a Launchpad for notes and a grid for params?
5. **Takeover from code:** a DSL hint such as `` $`…`.grid() `` that starts the takeover on evaluate, for performance sets.

---

## 10. Phases

1. **Model:** CST mode + `printMini`, `GridModel` projection, the edit operations, the coverage report. Pure TS, fully testable without hardware.
2. **Editor lock + session:** read-only literal, IPC round trip, engine push, external-edit sync, picker via a fake surface.
3. **monome:** serialosc driver, Steps + Keys view, Rust `positions` + `getCycleHighlight`, varibright and mono rendering.
4. **Depth:** Roll, Lanes, Params, cycle lens, zoom, bake, recall memory, 64/256 layouts.
5. **Other surfaces:** Launchpad and Push over MIDI through `GridSurface`.

Release note when phase 3 ships (kind `New`): "Take over any pattern with a monome grid: step-sequence it on the grid while it plays, and the pattern's text follows every press."
