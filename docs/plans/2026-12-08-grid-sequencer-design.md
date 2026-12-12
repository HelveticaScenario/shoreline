# Velocity, drum kits, and `$grid` — a live step sequencer for monome grid

Three PRs, each useful on its own, and each needed by the next:

1. **Velocity in mini-notation:** `c3'4` (Part A).
2. **Kit mode for patterns:** ``$`bd ~ sd ~`.kit(['bd', 'sd'])`` maps named hits to fixed lanes, with typed per-hit outputs (`seq.k.bd._trig`) (Part B).
3. **`$grid`:** a sequencer a monome grid plays live, in note or kit mode (Part C).

```js
const drums = $`bd ~ [bd,ch] ~ sd'3.5 ~ ch*2 ~`.kit(['bd', 'sd', 'ch']);
kick: $tr808.kick(drums.k.bd);
snare: $tr808.snare(drums.k.sd);

bass: $saw($grid(`c2 - eb2'3 _ g1 - c2 c2'2`));
kit: $grid(`bd - - - bd - - -, - - - - sd - - -`, { mode: 'kit' });
hats: $tr808.hiHat(kit.k.ch);
```

---

# Part A — Velocity in mini-notation (PR 1)

## A.1 Syntax

A value atom, `[…]` or `<…>` takes an optional velocity, `'` and a number from 0 to 5 (the knob range), the way a note takes an optional octave:

```
c3'4 e3 g3'2            c3 at 4, e3 at 5, g3 at 2
c3:M7'3                 the whole chord at 3
[c3 e3 g3]'2.5          every note of the group at 2.5
[c3'4.5 e3]'2.5         c3 at 4.5 (a note's own mark wins), e3 at 2.5
<c3 c3'4.5>'1.5         1.5 then 4.5 on alternate cycles
c3'4*2                  c3 at 4, twice
x'2.5?                  a trigger at 2.5, played half the time
```

- **Part of what it marks:** it goes straight after the value or group, touching it, and before any modifier or weight: `c'4*2`, `[c e]'4*2`, `c'4(3,8)`, `c'4@2`. Every kind of value atom takes one (notes, chords, scales, numbers, `2+`, `440hz`, `x`), as do `[…]` and `<…>`.
- **Nesting:** a note's velocity is its own atom's, else its innermost marked group's, else 5.
- **Errors say where it goes:** `c*2'4`, `[c e]*2'4` and `c@2'4` ("velocity goes straight after what it marks, before any modifier"), `~'2` ("a rest has no velocity"), and `c'4'2` ("velocity is given once").
- **The number:** a plain number (`'4`, `'2.5`, `'.5`). Values outside 0–5 are a parse error at the number. Per-cycle velocity is written per note (`<c'2 c'4>`).
- **A note without one is at 5**, full velocity, so every existing pattern sounds the same.
- **Only on values `$cycle` plays.** In number operands (`*<2 3>`, euclid arguments, `.fast` factors) a `'` is a parse error: "velocity isn't allowed in a number operand". A velocity in a `.trans` offset or a `.struct` rhythm is an error when the pattern lowers.

**Quotes.** A `'` can't go unescaped in a single-quoted JS string, so `$('c'4')` is a syntax error. Use a template (`` $`c'4` ``) or double quotes (`$("c'4")`). The docs say so next to the syntax, and the existing quick fix that turns `$'…'` into a template keeps working.

## A.2 Engine

| Piece                                                          | Change                                                                                                                                                                                                                                                            |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `grammar.peggy`                                                | `ElementBase = (FastSub / SlowSub / Value) Velocity?`, with `Velocity = "'" Number` and the 0–5 check at the number. A `'` after a modifier, on a rest, twice, or in an operand is an error naming where it goes                                                  |
| `MiniAST` (`ast.ts`, `crates/modular_pattern/src/mini/ast.rs`) | new variant `Velocity: [MiniAST, number]` / `Velocity(Box<MiniAST>, f64)`, wrapping the marked value or group. The operand trees (`MiniASTF64`/`U32`/`I32`) don't get it                                                                                          |
| `convert.rs`                                                   | lowers `Velocity` by mapping the subtree's values with `FromMiniAtom::with_velocity(v / 5)`, which sets only unmarked values, so the innermost mark wins. `supports_velocity` defaults to false, so only `SeqValue` and `IntervalValue` (scale degrees) accept it |
| `SeqValue::Voltage`, `IntervalValue::Degree`                   | gain `velocity: Option<f32>` (0–1); `SeqValue::velocity()` reads an unmarked note as 1                                                                                                                                                                            |
| Pattern methods                                                | velocity travels with the value, like pitch: `.trans`, `.scale`, `.glide`, `.fast`/`.slow`, `.struct` and `.beat` keep the velocity of the value side                                                                                                             |
| `$cycle`                                                       | at each note start, a voice's velocity is the `velocity` input (the groove velocity, 0–5 V) × the note's velocity. Unmarked notes give exactly today's output                                                                                                     |
| `test_parser.rs`                                               | mirrors `'` for the parity fixture (`peggy_parser_parity.json`)                                                                                                                                                                                                   |

Multiplying keeps groove accents working on marked notes. The `_velocity` output's range stays 0–5. Highlighting doesn't change: a leaf's span stays the atom, so the playing-note highlight doesn't cover the suffix.

## A.3 Docs, tests, release note

- **Docs:** a row in `$cycle`'s Values table, and an example that runs as written:

    ```js
    const mel = $`c3'5 e3'2 g3'3.5 e3'2`;
    out: $saw(mel).amp(mel._velocity);
    ```

- **Tests:**
    - TS parser: the accepted forms, the 0–5 errors, the misplaced-`'` errors, parity with Rust.
    - Lowering: velocity lands on the right haps, every tone of a marked chord, through modifiers.
    - `$cycle`: the velocity output with and without marks, under a groove, and through `.trans`/`.scale`/`.struct`; the block and sample paths agree.
- **Changelog (`New`):** "Give notes a velocity from 0 to 5 in mini-notation: `` $`c3'4 e3 [g3 a3]'2` `` sets `$cycle`'s `_velocity` output, scaled by the groove."

---

# Part B — Kit mode for patterns (PR 2)

## B.1 What it does

`.kit(symbols)` turns a pattern into a drum pattern. Each symbol names a hit, and a hit always plays on the lane at its position in the list.

```js
const drums = $`bd ~ [bd,ch] ~ sd ch ch*2 ~`.kit(['bd', 'sd', 'ch']);
// lane 0: bd   lane 1: sd   lane 2: ch
kick: $tr808.kick(drums[0]); // by index
snare: $tr808.snare(drums.k.sd); // by name (B.4)
hats: $tr808.hiHat(drums.k.ch).amp(drums.k.ch._velocity);
```

- **Lanes:** the `$cycle` has exactly as many lanes as the kit has symbols. Lane i carries symbol i's gate, trigger and velocity.
- **Pitch:** the CV output is 0 V on every lane.
- **Simultaneous hits:** hits on different lanes overlap freely (`[bd,ch]`). A hit on a lane that's still sounding retriggers that lane.
- **Everything else stays mini-notation:** velocity (`sd'3.5`), ratchets (`ch*2`), probability (`ch?`), alternation (`<bd sd>`), euclid (`bd(3,8)`), `{…}` and `!` all work as in any pattern.

**`.kit()` with no arguments** uses the default kit, the same list `$grid` plays in kit mode (`DEFAULT_KIT`, §C.2): `bd sd ch oh cp rs lt ht`, in that lane order. So ``$`bd ~ sd ~`.kit()`` and a kit `$grid` agree on what `bd` is and which lane it's on.

**`symbols`** is an array of string literals (`['bd', 'sd', 'ch']`). An array, rather than a comma-separated string, is what lets TypeScript read the names cheaply for `.k` (B.4). Each symbol is a letter followed by letters or digits (so `.k.<symbol>` is a valid member name), the symbols are unique, and there are 1–16 of them. Anything else is an error on the argument.

## B.2 Parsing and resolving symbols

- **Grammar:** mini-notation gains a **word** atom: a run of letters and digits starting with a letter that isn't already another atom (`bd`, `sd`, `rim`, `tom1`). It's tried after the other values, so `c3`, `x` and chords parse as they do today.
- **Resolving:** `.kit` walks the AST of every value source in the pattern and resolves each atom by its **source text** (`source.slice(span)`): an atom whose text is a symbol becomes `{ Kit: index }`.
    - Matching on text means a symbol that also reads as a note or trigger still works. `cb` (c-flat, or a cowbell), `a` and `x` are all fine as symbols.
    - A word that isn't a symbol is an error: "`tom` isn't in the kit: bd sd ch". Any other value is one too: "a kit plays its symbols (bd sd ch), not `3`".
    - Only value sources are resolved: a `.struct` pattern and `.fast`/`.beat` factors keep their atoms.
- **A word without a kit:** when the pattern is played, a word atom in a pattern with no kit is an error: "`bd` names a kit hit: play it in a kit, with .kit(['bd', …])". Patterns that parsed before never contain one, so nothing breaks. A number running into a letter (`2v`) stays a parse error rather than a number and a word.
- **Wire payload:** `{ __kind: 'KitPattern', pattern, symbols, argument_spans }`, a wrapper like `.fast`'s, whose `pattern` already holds the resolved atoms. Rust lowers a `Kit` atom to a 0 V `SeqValue::Voltage` carrying `lane`, so velocity marks and every pattern method treat a hit as they treat a note.

## B.3 Engine (`$cycle`)

- **Lane count:** a kit payload fixes the lane count at `symbols.len()`. `seq_derive_lane_count` returns it, and a `lanes` param that disagrees is an error.
- **Routing:** a hit (a value with a `lane`) bypasses voice leading. It goes straight to its lane, retriggering that lane the same way a voice is retriggered today. Lanes never steal from each other.
- **Outputs:** pitch is 0 V. Gate, trigger and velocity behave as for notes; velocity is the groove velocity × the hit's `'`.
- **Highlighting:** works unchanged, because the atoms keep their spans.

**Pattern methods on a kit:**

- **Kept:** `.fast`, `.slow`, `.struct` (hits from the value side), `.beat`, `.playhead`, `.ribbon` and `.cycle` all return kit patterns.
- **Errors:** `.scale`, `.trans` and `.glide` ("a kit has no pitch"), and `.kit` on a kit.
- **`$arrange`:** sections must all be kits with the same symbols, or `.kit` is applied to the whole arrangement.
- **`concat`:** joining kits gives a plain multi-lane signal without `.k`.

`kit` joins `PATTERN_METHODS`, and `kit` and `k` join `RESERVED_MEMBER_NAMES` (`crates/reserved_member_names.rs`), which also stops modules being named `$kit…` or `$k…`.

## B.4 Per-hit outputs: `.k`

`seq.k.bd` is the `bd` lane of the kit's `$cycle`, with every output (`.k.bd._trig`, `.k.bd._velocity`, …) and the contextual default intact (`$perc(seq.k.bd)` takes `bd`'s gate).

**Runtime.** `seq.k.bd` is exactly `seq[0]`. Indexing already goes through `slice`, and `sliceRoot` (`GraphBuilder.ts`) keeps every output of the root and its contextual default, so there's nothing new to make work. `.k` is a frozen object of lazy getters, one per symbol, so a patch pays only for the lanes it reads.

- **Where it exists:** on a kit pattern's handle (`isCycleMember` admits `k` when the payload is a kit), on a `$cycle(kitPattern)` / `.cycle()` result, and on a kit `$grid`'s result.
- **Where it doesn't:** on slices and lanes of those (`seq.slice(0, 2)` and `seq[0]` have no `.k`), and on anything that isn't a kit.

**Types** (`src/main/dsl/libGen/patternTypes.ts`):

```ts
type KitLanes<K extends string> = { readonly [P in K]: CycleOutputs };
type KitOutputs<K extends string> = CycleOutputs & { readonly k: KitLanes<K> };

/** Generated from DEFAULT_KIT, so runtime and declarations share one list. */
type DefaultKit = 'bd' | 'sd' | 'ch' | 'oh' | 'cp' | 'rs' | 'lt' | 'ht';

interface Pattern {
    kit(): KitPattern<DefaultKit>;
    kit<const S extends readonly string[]>(symbols: S): KitPattern<S[number]>;
}
interface KitPattern<K extends string> extends PatternModule {
    readonly k: KitLanes<K>;
    fast(factor: number | string): KitPattern<K>;
    slow(factor: number | string): KitPattern<K>;
    struct(boolPattern: string): KitPattern<K>;
    beat(t: number | string, div: number | string): KitPattern<K>;
    playhead(playhead: LaneSum<Signal>): KitPattern<K>;
    ribbon(offset: number, length: number): KitPattern<K>;
    cycle(...rest: DropFirst<Parameters<typeof $cycle>>): KitOutputs<K>;
    concat(other: Pattern | CycleOutputs): CycleOutputs;
}
// and a $cycle overload: $cycle<K extends string>(pattern: KitPattern<K>, …): KitOutputs<K>
```

- **Literal names for free:** the `const` type parameter infers `['bd', 'sd']` as a readonly tuple of literals, so `S[number]` is `'bd' | 'sd'`, with no template-literal parsing of strings.
- **The default kit:** `.kit()` returns `KitPattern<DefaultKit>`, a fixed union, so `.k.` completes the eight default names exactly as it completes an explicit list's. The language server offers no string completions inside an array literal, so `.kit(['` suggests nothing.
- **`.k` only on kits:** it's declared only on `KitPattern` and `KitOutputs`, so `.k` doesn't autocomplete on a plain pattern, and `.scale` doesn't autocomplete on a kit.
- **Each lane is an ordinary `CycleOutputs`:** member completion, hover, signature help and the contextual-default hints (`‹._gate›`, which come from runtime resolution records, not types) all work on `.k.bd` unchanged.
- **Cost:** one small mapped type over a union of at most 16 literals, so checking and lowering stay effectively as fast as today. A test (B.5) holds that.

## B.5 Tests and release note

- **Parser:** word atoms. A word next to every existing atom parses as before, as do `cb` and `x`. Word atoms take modifiers (`bd'4*2?`, `bd(3,8)`).
- **`.kit` resolution:** text matching (including `cb`), the unknown-atom error with its span, the word-without-kit error, and the symbol-list errors (format, duplicates, count).
- **Engine:** hits route to fixed lanes, retrigger, and leave CV at 0. Velocity works per hit. The lane count matches the symbols, and a `lanes` param that disagrees is refused. The block and sample paths agree.
- **Runtime outputs:** `seq.k.bd`, `seq[0]` and `seq.slice(0, 1)` all keep every output and resolve `$perc(...)` to the gate, recorded as contextual-default hints.
- **Types (`chainTypes.test.ts`, LSP harness):**
    - `.k.bd._trig` type-checks, an unknown symbol is an error, and `.k` is absent on non-kits.
    - Completion on `.k.` lists the symbols, and lists the default kit after `.kit()`.
    - `.fast(2).k` keeps the symbols, and `$cycle(kit)` has `.k`.
    - Checking a patch with a 16-symbol kit adds no measurable time over the same patch without it.
- **Changelog (`New`):** "Drum patterns: ``$`bd ~ sd ~`.kit(['bd', 'sd'])`` plays each named hit on its own lane, read by position (`drums[0]`) or by name (`drums.k.bd._trig`)."

---

# Part C — `$grid` (PR 3 onward)

## 1. Why a control, not a pattern

A `` $`…` `` literal becomes a JavaScript pattern object, which `const`s, pattern methods, interpolation and functions can reshape before any `$cycle` sees it. Its link to the engine only exists when the patch is evaluated. `$grid` is a control, like `$slider`: the grid writes the string, and the engine plays exactly that string, without evaluating the patch, so other edits that haven't been applied stay unapplied.

- **Identity:** call order, like `$cycle`. The n-th `$grid` the patch calls is `$grid-n`. Evaluating carries state across with the similarity remap. The ID is what a tab selects (§5.1) and what `setModuleParam` targets.
- **Finding the string:** the factory records the steps argument's span (`__argument_spans`), as `$cycle` does, plus the span of the call's argument list for a `$grid()` with no string. The editor's highlighting already keeps these as tracked ranges (`moduleStateTracking.ts`), so they follow edits made around them since the last evaluation. Write-back uses them.

## 2. The DSL

```ts
$grid(steps?: string, options?: {
    mode?: 'note' | 'kit';   // default 'note'; changes only by evaluating
    lanes?: number;          // note mode: most notes sounding at once (1–64), default 1. Changes only by evaluating
    scale?: string;          // note mode: the steps are degrees of this scale ('c(minor)'); the grid writes it (§5.4)
    struct?: string;         // note mode: '<x - x x>*N', which samples the steps as `.struct` does; the grid writes it (§5.5)
}): Collection
```

The steps are written `<steps>*N`, N steps to a cycle (1–256), and play exactly as that string does in `` $`…` ``: `'<c3 - e3 ->*16'`. `$grid()` with no steps starts at 16.

- **The result:** the `$cycle`'s outputs. In kit mode the declarations type it `KitOutputs<DefaultKit>` (Part B), through an overload on `mode: 'kit'`, so `kit.k.ch._trig` and `kit[2]` work as in Part B.
- **Modes:** `mode` decides what the steps mean and how the grid's step editor looks (§5.2, §5.3). It changes the lane count, so, like `lanes`, it changes only by evaluating, never from the grid.
- **Kit mode** plays the default kit, in this lane order:

    `bd sd ch oh cp rs lt ht mt cr rd cb sh ma cl pc`: bass drum, snare, closed and open hat, clap, rim shot, low and high tom, then mid tom, crash, ride, cowbell, shaker, maracas, claves and percussion.

    These match `$tr808` and `$tr909` voices. The kit is `DEFAULT_KIT` in `src/shared/grid/kit.ts`, so the factory, the session, the type declarations and `.kit()` with no arguments (Part B) share one list. It lands in PR 2, with `.kit()`. `lanes` is an error in kit mode, because the kit fixes the count at 16.

- **Struct:** in note mode, `struct` is step notation of `x` and rests, at its own N and length, wrapping the steps (or their `ScalePattern`) in a `StructPattern`, so the `$grid` plays the note sounding at each `x`, exactly as `.struct(...)` does. Its span is the struct's highlight source, after the steps'. `$cycle` counts the lanes of struct-sampled steps as of the steps themselves. An empty struct samples nothing, and the `$grid` plays every step.
- **Empty:** `$grid()` and ` $grid(`) `are valid and play nothing. Options with no steps yet take an empty string:` $grid(`, { mode: 'kit' }) `.
- **Literals only:** `steps` is a string literal or a template with no interpolation, and `options` is an object literal of literals. At evaluation the factory compares the value with the source text at the argument's span and rejects anything else with an error on the argument, so the grid can always write back.
- **Too many notes:** in note mode, a string that sounds more notes at once than `lanes` is refused at evaluation by Rust's `$cycle` param validator. It sweeps the baked haps as `seq_derive_lane_count` does, across every loop of `<…>` steps, counting a chord symbol's tones (`c3:M7` needs 4). The error is on the step's span: "`[c3,e3,g3]` plays 3 notes at once but this `$grid` has 1 lane: set `{ lanes: 3 }`". The grid never writes such a string, so it only comes from text typed by hand or a lowered `lanes`.

**Engine.** `$grid` is a `$cycle` whose pattern is a `Steps` payload:

```rust
// crates/modular_mod_core/src/seq/seq_value.rs
pub enum SeqPatternSource { …, Steps(StepPatternPayload) }

pub struct StepPatternPayload {
    pub ast: MiniAST,          // parsed TS-side like every pattern; kit symbols already resolved (Part B)
    pub source: String,
    pub all_spans: Vec<(usize, usize)>,
    pub steps_per_cycle: u32,
    pub kit_size: Option<u32>, // Some(16) in kit mode
}
```

Parsing stays TS-side (`src/main/dsl/miniNotation`): at evaluation in the factory, and live in the grid session in main. Rust lowers the steps as `<…>*steps_per_cycle` (below), with the kit routing of Part B in kit mode. Because the payload carries `source` and `all_spans`, the editor's playing-step highlight works on `$grid` strings with no extra code.

## 3. Step notation

The steps are written in a strict subset of mini-notation. **A step string `<steps>*N` plays exactly as that mini-notation:** each step lasts 1/N of a cycle, and each comma voice (a kit lane) loops at its own length, the way kria and Circuit give each lane its own length. (`{steps}%N` gives the same haps for everything step notation allows, but `<…>*N` doesn't depend on `{…}` staying in the language.)

**A `<…>` step advances once per loop of its lane, not once per cycle.** In `<c3 <e3 g3> ~>*16`, the 3-step lane plays `e3` on its first loop, `g3` on its second, and so on, five loops a cycle. That's how Elektron's trig conditions count too (per loop of the pattern), and it matches per-cycle alternation only when the lane is exactly N steps long.

### 3.1 Note mode

One voice: one space-separated step per grid column.

| Step                | Meaning                                                        | Grid                          |
| ------------------- | -------------------------------------------------------------- | ----------------------------- |
| `c3`, `eb`, `x`     | a note, or a bare trigger                                      | onset at that pitch           |
| `c3:M7`             | a chord symbol; its tones count against `lanes`                | root + chord tones            |
| `[c3,e3,g3]`        | notes together; more than `lanes` is an error                  | several pitches in one column |
| `-`, `~`            | rest                                                           | empty                         |
| `_`                 | tie: the previous step holds through this one                  | tail cell                     |
| `c3'4`              | velocity, on each note (Part A): `[c3'4,e3'4]`, `<c3'4 ->`     | kept as the grid edits it     |
| `s*2`, `s*3`, `s*4` | ratchet                                                        | kept as the grid edits it     |
| `s?`, `s?0.25`      | probability                                                    | kept as the grid edits it     |
| `<s s …>`           | the step per loop: `<c3 ->` plays every other loop of the lane | per-loop step; loop lens      |

Numbers typed by hand (`0`, `60`) play as `$cycle` plays them, and the grid shows them at that pitch. The grid itself writes notes.

### 3.2 Kit mode

One voice per kit symbol, separated by top-level `,`. Each voice holds one symbol and rests, and voices can have different lengths:

```js
$grid(
    `
  bd -  -  -  bd -  -  - ,
  -  -  -  -  sd -  -  - ,
  ch ch ch'3 ch ch ch ch'3 ch*2
`,
    { mode: 'kit' },
);
```

- **Steps:** a step is the voice's symbol, with its `'` (`sd'3.5`), `*`, `?` and `<…>` (`<sd'3.5 ->`), or a rest. Ties (`_`) and stacks (`[bd,sd]`) aren't kit steps: each hit is one lane's step.
- **Errors:** a voice mixing symbols, two voices for one symbol, and symbols outside `DEFAULT_KIT` are all errors at the span.
- **Lane order:** the voices may come in any order, and lanes follow the kit, not the text.
- **Empty lanes:** a lane with no voice is silent. The grid writes a voice only for lanes with at least one hit, in kit order, one per line.

### 3.3 Both modes

- **Canonical order** when the grid writes a step: the note with its `'`, then `*`, then `?` (`c3'3.5*2?0.5`). Each note of a stack or `<…>` step carries its own velocity (`<c3'3.5 eb3'2>*2`). Any order mini-notation accepts is fine by hand.
- **Left out:** `[a b]` subdivisions (use more steps per cycle), `@`, `!`, `|`, euclid, `{…}`, `/` and `.` feet. Top-level `,` is also out except between kit voices. The factory reports each as an error that names the step-notation way to write it, e.g. "`bd(3,8)` isn't step notation: write it out as `bd - - bd - - bd -`".
- **Writing back:** the grid prints the whole string, laid out as the second **Layout** in §5.2 describes. It keeps the rest spelling and the spelling of the steps it doesn't touch.
- **Rests:** the grid writes a rest as `-`, the way most step sequencers draw an empty step. It writes `~` only into a string that already spells its rests `~` (more `~` than `-`), so a hand-written string keeps its spelling.
- **Quotes:** a string the grid creates is a template literal, so a `'` never needs escaping. If an existing `'…'` string would gain a `'`, the grid turns it into a template.

## 4. Live behaviour

### 4.1 A press

1. **Engine:** the grid session (`src/main/grid/session.ts`, main process) updates its step model, parses the new string, and calls `synth.setModuleParam(moduleId, '$cycle', params)`. That rebuilds the module and swaps it in with `transfer_state_from`, the same path a module takes in an immediate patch update. So a step change is heard exactly as an immediate update changing that pattern would be: notes, voices and position carry over, and new steps play from the next query. A test (§7) holds the two paths to the same output.
2. **Text:** the session sends `GRID_STEPS {moduleId, text}` to the renderer.
3. **Renderer:** it overwrites the steps argument's tracked range with `text`, whatever the range holds now. If the call has no arguments, it inserts the string: `$grid()` → ``$grid(`c3 - …`)``. One gesture (a tap, or a held step with its keys) is one undo step, through the panel `EditGesture` path. Nothing else in the document changes or runs.
4. **Call deleted:** if the call is gone since evaluation, there's nothing to write into. The press still changes the engine until the next evaluation.

Text typed by hand in a `$grid` string applies on the next evaluation, like any literal; the next press overwrites it. **Undo** from the editor reverts the string, and the renderer pushes the reverted text through the same `setModuleParam` path, so the grid redraws, as a slider jumps back after an undo.

### 4.2 Patch evaluation

After a run, every tab re-reads its steps from the patch: what the grid last wrote, unless the string was edited by hand. Changes to `mode`, `lanes` and the `*N` of the steps take effect here, and a tab whose mode changed switches its step editor. The selected tab stays selected; if the patch no longer has its ID, the selection moves to the nearest remaining tab. Tabs appear and disappear as evaluation adds and removes `$grid` calls.

### 4.3 Lights

- **Live state:** the `$cycle` live state gains `position: Option<f64>`, the grooved playhead it last played at, written on the audio thread into the existing `Copy` highlight slot with no allocation. `getCyclePositions(ids)` reads it; each lane's step and loop follow from it (`floor(pos·N) mod len`, `floor(floor(pos·N)/len)`), so kit lanes need no per-voice state.
- **Polling:** main calls `getCyclePositions` for every `$grid` once per LED frame (≤ 60 fps): the selected one for its cursors, the others for their tab flashes.
- **Accuracy:** because the cursors come from the engine, they move over rests and follow groove and swing exactly.

## 5. On the grid (monome 128, 16×8)

The left half works like a Push's pads; the right half holds a few buttons, and, while a held button is down, a screen over the whole grid.

```
x:      0 1 2 3 4 5 6 7 | 8           …  15
rows 0–3  32 steps, 8 a row          |
rows 4–7  pads (note: 8×4 keyboard;  | (8,6) +   (15,5) ⇧ shift
          kit: 4×4 drum pads)        | (8,7) −   (15,6) S scale (hold)
                                     |           (15,7) T tabs (hold)
                                     |           (15,4) X struct (hold)
                                     |           (15,3) × speed (hold)
                                     |           (15,2) L live (toggle)
```

Pressing a pad sounds only while live is on (L toggles it): the pad's note, or its kit lane's hit, plays through the `$cycle` from press to release, over the steps. The grid sends `playLiveNote(id, key, kit, on)`, which reaches the module on the audio thread as a message, not a patch update. A note takes the lane already playing it, else a free lane, else one the steps play, else the oldest live note's; a kit hit plays its own lane. A pad lets go of the note it started, and turning live off or holding a screen lets go of every note.

### 5.1 Steps (rows 0–3)

- Steps 0–31, eight to a row; a sequence or kit lane is at most 32 steps.
- Inside the length an empty step lights dim; a dropped step past the end is off, and comes back on lengthening; ties medium, onsets bright; the playhead and a held step full.

### 5.2 Note mode

- **Pads (Push's 4ths layout):** each pad to the right is the next note, each row up a fourth. Chromatic, a pad is a semitone and a row five; the key's notes light 4, its root 7, the rest 1. In key, a pad is the next degree and a row climbs the degrees below a fourth (3 in a seven-note scale), so every pad is in the scale. + and − move the pads an octave (a scale's length in key); with ⇧ one note.
- **Choosing notes:** a tap picks a pad's note for new steps; pads pressed together pick a chord, up to `lanes` (the newest kept).
- **Tap a step:** a step that plays turns off; otherwise it takes the chosen notes, or, with none chosen, what it held before, else the note to its left. Only a tap toggles: a release within 300 ms of the press, acted on at the release. A longer press, or a step held to tie or change its notes, changes nothing as it comes up.
- **Hold a step:** its notes light on the pads; a pad adds its note or takes it off, as `[c3,e3]` up to `lanes`. Chromatic, notes that make a chord are written as one (`c3:M`), named by `nameNotes`.
- **Hold a step + press another step:** tie through it with `_`; an earlier step ties through the last step into the first, so the steps start with `_` (`<_ - e3 _>*4`). Mini-notation has no step before the first to hold, so such steps play from the held note with the steps after it rotated before it, `late` by the steps before that note (`StepPatternPayload.late`, `Pattern::late`); the source and its spans stay as written, and a `<…>` step moved past the loop's start plays from its next entry so each loop sounds as written. A leading `_` goes when the last step stops holding a note.
- **⇧ + a step:** the sequence's length.

### 5.3 Kit mode

- **Pads:** the 16 hits of `DEFAULT_KIT` as a 4×4 at the bottom left, `bd` bottom left, lane = row·4 + column counting from the bottom.
- **Tap a pad:** select its lane; the steps show it. **Tap a step:** toggle a hit there. Like every key that can be held, a step or pad acts only on a tap, released within 300 ms; a pad held while a step sets its lane's length does nothing as it comes up.
- **Hold a pad:** the steps show its lane. **+ press a step:** that lane's length (each lane loops on its own, §3). A lane with no hits has no voice to write it in, so the session keeps its length, and a lane whose last hit goes keeps its own, until the lane's first hit writes it; until then its steps light to that length.
- **Pad lights:** an empty lane dim, a lane with hits medium, the selected and the sounding full.

### 5.4 Scale (hold S, note mode)

- Rows 0–1: the twelve roots as a piano keyboard, the white keys C–B on row 1 (columns 0–6), the black keys above them (columns 1, 2, 4, 5, 6): the key's root full, its other notes bright, the rest dim. Right of it on row 0, columns 8–15: the root's octave, 1 to 8, written into the spec (`c3(major)`; 4 lit for a spec with none). On row 1, columns 9 and 10: In key, then Chromatic. Rows 2–: the scales (`GRID_SCALES`: major, minor, the modes, harmonic and melodic minor, the pentatonics, blues, whole tone).
- **In key** writes `{ scale: 'c(minor)' }` into the `$grid`'s options, in `.scale(...)`'s syntax, and the steps are degrees of it (`0`, `4+`), wrapped in a `ScalePattern`. A new root or scale rewrites only the scale, so every step moves into the new key.
- **Switching** between In key and Chromatic rewrites the steps to sound as they did: degrees become notes in the old key, and notes (a chord symbol's tones each) become degrees of the new key, raised with `+` outside the scale.
- **Chromatic:** no scale in the patch; the key only chooses which pads light, kept per tab across runs.

### 5.5 Struct (hold X, note mode) and speed (hold ×)

- **Struct:** while X is held, the struct's steps take the place of the tab's on rows 0–3, lit and edited as kit steps are: a tap turns an `x` on or off, ⇧ and a step sets the struct's length, and its playhead runs at its own speed. A `$grid` with no struct shows a cycle of rests at the steps' speed. The struct is written into the options only while one of its steps plays, so turning off its last `x` takes it out.
- **Speed:** while × is held, row 0 offers the steps' N (1, 2, 3, 4, 6, 8, 12, 16, 24, 32) and, in note mode, row 1 the struct's; the one playing is lit. A speed rewrites only the `*N`. In kit mode, row 0 shows and sets the chosen lane's N, or with ⇧ every lane's; the string then holds a `<steps>*N` per speed between top-level commas (`<bd - - -, - sd>*16, <ch ch ch>*12`), lanes in kit order and each lane in its speed's group, and a lane with no voice keeps the speed it was given until its first hit takes it.
- Screens held together show the last one pressed, so × over X sets the struct's speed and lets go back to the struct.

### 5.6 Tabs (hold T)

A key for each `$grid` in call order from the top left, up to 127. Selected full, others dim, flashing medium as their sequence starts a step. Tap one to select it; the view switches to it at once, and each tab keeps its pads, notes and lane.

### 5.7 Other sizes and devices

- **16×16:** plays the 16×8 layout on its top half.
- **Mono-bright grids** (40h, series, arduinome) and **8×8:** not supported, and left out of the grids Settings lists, as arcs are.
- **Levels:** off and four more, as ansible's firmware lights its grid: dim 4, medium 8, bright 12, full 15. Dim: empty steps, notes outside the key, empty drum pads, buttons, options, tabs. Medium: ties, notes in the key, drum pads with hits, the key's notes on the scale screen, a tab flashing until halfway through its step (60 ms at most), so steps played back to back blink. Bright: onsets, root pads, a button held. Full: the playhead, a held step, selected and sounding pads, the option and tab chosen.
- **Rendering:** the grid is a React app (`src/shared/grid/ui/`) on a renderer of its own (`react-reconciler`) whose one host element is a key: `<Key x y lit onPress />`. `lit` is a cell _kind_ (onset, tail, cursor, pad, padRoot, padSounding…), which `levelOf` maps to a varibright level; of two keys at one place the later lights it and hears its presses. What the player chooses on the grid (held steps, the screen shown, each tab's pads and notes) is React state, and a press commits its updates before the next key or frame. The guide's diagrams render the same `GridApp`, pressing keys as a player would.

## 6. Device layer (`src/main/grid/`)

- **`serialosc.ts`:** one `node-osc` server, which hears serialosc and every grid and sends to them; discovery on UDP `127.0.0.1:12002` (`/serialosc/list`, `/serialosc/notify`), `/sys/prefix /shoreline`, `/sys/size`, keys from `/shoreline/grid/key`. LEDs go out as `/grid/led/level/map` per changed 8×8 quad.
- **`surface.ts`:** the `GridSurface` interface (size, palette, control layout, keys in, states out).
- **`session.ts`:** the tabs and the selected `$grid`, a step model per tab (note or kit), gestures → steps.
- **`controller.tsx`:** renders `GridApp` on the surface each LED frame and on each key, from the session's tabs and the playheads.
- **Settings:** "Grid" shows the serialosc state and, with several grids connected, which one plays (stored as `gridDevice` in the app config). serialosc is a separate install from monome; Settings links to it.
- **Undo:** the editor's undo history holds every grid write, steps, scale and struct as one step.
- **IPC:**
    - `GRID_DEVICES` (main → renderer).
    - `GRID_SELECTED {moduleId}` (main → renderer: moves the badge).
    - `GRID_STEPS {moduleId, {steps, scale, struct}}` (main → renderer).
    - `GRID_REVERTED {moduleId, {steps, scale, struct}}` (renderer → main, after an editor undo).

    Main knows every `$grid` and its mode from the applied patch graph.

## 7. Tests

- **Step notation (TS):**
    - The subset check accepts exactly §3 in each mode.
    - Every accepted string plays the same haps as `<steps>*N` as plain mini-notation (with `.kit(DEFAULT_KIT)` in kit mode).
    - Empty and absent strings play nothing.
    - `lanes` in kit mode is an error.
- **Lane check (Rust):** a note-mode string needing more lanes than set is refused with the step's span: plain chords, chord symbols, and a chord in one loop of a `<…>` step. A string that fits passes, and the default is 1.
- **Same as a patch update (Rust):** a `$cycle` changed through `setModuleParam` and one changed by an immediate patch update render the same samples across the change.
- **Session (TS, pure):**
    - Every gesture's output passes the subset and lane checks.
    - Toggling on and off returns the same string.
    - Line breaks, alignment, rest style and accidentals survive.
    - A string that gains a `'` is never left single-quoted.
- **Write path (TS):**
    - With an edit elsewhere not yet evaluated, a press changes only the steps string and the engine, and the patch isn't run.
    - A string edited by hand is overwritten.
    - `$grid()` gains a string, and an empty string is filled.
    - Undo reverts both string and engine.
- **Types:** `$grid(…, { mode: 'kit' }).k.ch._trig` type-checks. A note-mode `$grid` has no `.k`.
- **e2e:** a fake serialosc (UDP in the test) drives presses against the app with `MODULAR_BACKGROUND_LAUNCH=1`, in both modes, and checks the string, tab switching and the LED frames.
- **Rust live state:** a `position` test, and the alloc audit (`pnpm build-native-alloc`) with a grid connected.

## 8. Experimental

`$grid` ships experimental: its options, step notation, standard kit and grid layout aren't settled. It's a module the DSL builds, so the flag goes on its docs entry in `src/shared/dsl/dslModuleDocs.ts`: `FunctionDoc` gains `experimental`, passed through to the `ReferenceEntry` field that the hover, completion and Docs panel already read. Changes to its API or sound after release are changelog kind `Breaking`, and it shows in `pnpm experimental:report`.

## 9. Phases

1. **PR 1:** velocity `'` (Part A).
2. **PR 2:** kit mode (Part B). `.k` and its types can follow as **PR 2b** if they turn out larger than the rest.
3. **`$grid` core:** the `Steps` pattern source in both modes, the factory, `DEFAULT_KIT`, and the live write path driven from a test surface.
4. **monome:** the serialosc driver, the Push-style step editors, the held tab and scale screens, `$cycle` playhead live state.

Later updates: per-step velocity, ratchet and probability on the grid, "Convert to `$grid`" for existing patterns, an optional read-only lock on the selected string, and Launchpad and Push over MIDI.

Release note when phase 4 ships (kind `New`): "``$grid(`c2 - eb2 _`)`` (experimental): a step sequencer you play live from a monome grid, for notes or, with `{ mode: 'kit' }`, drums. Presses are heard at once and written into the patch, without re-running it."
