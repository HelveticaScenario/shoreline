# Pattern architecture

A pattern is text such as `` $`c4 [e4 g4] <a4 b4>` ``, written in
**mini-notation**, a small language for rhythm and pitch modelled on Strudel.
This area turns that text into notes and plays them with a module called
`$cycle`, which puts out pitch, gate, trigger and velocity. Time is counted in
**cycles**; with the global clock, one cycle is one bar.

**Covers:** `crates/modular_pattern/src/`, `src/main/dsl/miniNotation/`, `src/main/dsl/patterns.ts`, `crates/modular_mod_core/src/seq/lower.rs`, `crates/modular_mod_core/src/seq/operand.rs`, `crates/modular_mod_core/src/seq/seq_value.rs`, `crates/modular_mod_core/src/seq/seq.rs`, `crates/modular_mod_core/src/seq/cache.rs`, `crates/modular_mod_core/src/seq/glide.rs`, `crates/modular_mod_core/src/seq/highlight.rs`

## From text to notes

```
pattern text
  │ parse, while the patch runs      src/main/dsl/miniNotation/parser.ts
  ▼
payload: syntax tree, text, spans    src/main/dsl/miniNotation/index.ts
  │ travels as JSON in $cycle's params
  ▼
SeqPatternSource                     crates/modular_mod_core/src/seq/seq_value.rs
  │ lower                            crates/modular_mod_core/src/seq/lower.rs
  ▼
Pattern<SeqValue>                    src/lib.rs
  │ bake every cycle of the loop     crates/modular_mod_core/src/seq/cache.rs
  ▼
lists of timed notes
  │ read by the playhead, on the audio thread
  ▼
pitch, gate, trigger, velocity       crates/modular_mod_core/src/seq/seq.rs
```

Only the last step runs on the audio thread. To
[the language](../../src/lang/ARCHITECTURE.md) a pattern is an ordinary tagged
template; only the code here reads what is inside it.

## Parsing

Patches are parsed in TypeScript only. The grammar is
`src/main/dsl/miniNotation/grammar.peggy`, from which `pnpm build:grammar`
generates `src/main/dsl/miniNotation/grammar.generated.ts`. CI fails if the two
do not match.

The result is a tree. Each value in it keeps its **span**, its place in the
text, for highlighting. The tree is declared twice, in
`src/main/dsl/miniNotation/ast.ts` and `src/mini/ast.rs`, and the JSON shape is
the one Rust's serde reads.

Rust has a small parser of its own, `src/mini/test_parser.rs`, so that Rust
tests can write patterns as text. It reads only part of the grammar. To keep the
two in step, a TypeScript test compares the real parser's trees with a committed
file (`src/__fixtures__/peggy_parser_parity.json`), and
`tests/peggy_parser_parity.rs` checks that the Rust parser gives the same ones.

## What a patch holds

`$` returns a **handle**: a proxy with the pattern methods that otherwise acts
as a signal. The payload behind it stays out of the script's reach
(`src/main/dsl/patterns.ts`). Using the handle as a signal, or reading an output
such as `seq._gate`, makes the `$cycle` that plays it, once; every later use
shares that one. Calling `$cycle(pattern)` or `.cycle()` makes a separate one.

Besides `.cycle`, there are two kinds of method:

- **Those that change the notes** (`.fast`, `.slow`, `.struct`, `.beat`,
  `.glide`, `.scale`, `.trans`, `.shift`, `.kit`) wrap the payload in another
  one. Its `__kind` tells Rust which wrapper it is. `$arrange` wraps several
  patterns to play one after another. Where a method takes a pattern (`.struct`'s
  rhythm, a `.fast` factor), it takes text or another handle, whose payload it
  wraps too.
- **Those that set up the player** (`.playhead`, `.ribbon`, `.groove`,
  `.velocity`, `.lanes`) leave the notes alone. They travel with the handle and
  become params of its `$cycle`, unless the `$cycle` call names them itself.

`.pianoroll` and `.scope` do neither: they draw the handle's `$cycle`, and pattern
methods still apply after them. `.pianoroll` returns the same handle. A scope draws
the output its own result is used as, so `.scope` returns a new handle, played by
the same `$cycle`. A result never used draws the pitch, or a kit's triggers.

## Pattern as a question

In Rust, a `Pattern<T>` (`src/lib.rs`) stores no list of notes. It answers a
question: what happens between these two times? Operators are patterns that ask
their children: `[a b]` asks each child about its share of the cycle, and
`.fast(2)` asks for twice the time, then squeezes the answers.

Each answer is a **hap** (`src/hap.rs`): a value, the `whole` time it lasts and
the `part` of it inside the question. A note starts in a hap only if the two
begin together. Times are exact fractions (`src/fraction.rs`), so nothing
drifts.

Random operators (`?` and `|`) draw from the time and a seed the parser gives
each one (`src/random.rs`), so the same question always has the same answer.

## Lowering: pitches and scales

`src/mini/convert.rs` turns a tree into a pattern of any value type that can be
made from an atom: notes, degrees, numbers or on/off steps.
`crates/modular_mod_core/src/seq/lower.rs` applies the wrappers and settles
pitch.

A plain pattern lowers straight to volts, one per octave with 0 at C4. A bare
number is a voltage, and `.trans` shifts by semitones. A **scale pattern**, one
under `.scale(…)`, lowers to scale degrees, each carrying its scale, and becomes
volts only at the very end. So `.trans` moves by degrees, even across sections
in different scales. `.shift` adds volts to either kind; a degree carries them
until its scale has given it a pitch.

A pattern given to a method lowers in the same way, but to what the method
reads: on/off steps for `.struct`, numbers for `.fast`, `.slow`, `.beat` and
`.glide`, offsets for `.trans`, volts for `.shift`
(`crates/modular_mod_core/src/seq/operand.rs`). The timing methods and
`$arrange` work in all of them. Pitch methods make a pattern of notes: `.struct`
reads each of its notes as a step, and a number argument refuses it, as it does
note names. Of the pitch methods, an offset takes only `.trans`, which adds to
it, and volts take only `.shift`. Steps of a `.struct` rhythm that start
together become one, as long as the shortest (`src/structure.rs`).

Scale and chord names are read by `crates/modular_dsp_common/src/scale.rs`, and
the ways `.trans` and `.shift` line up two patterns are in `src/sp_combine.rs`.

## Playing without allocating

Asking a pattern takes memory and time the audio thread cannot spare. So
`$cycle` asks in advance. When its params are read, it **bakes** every cycle in
its loop window, the `ribbon`, into lists of notes sorted by time. The window is
long by default; when it ends, the same notes repeat, random choices included.

On each sample, `$cycle` folds the playhead into the window and starts the notes
it has just entered. Entering is what counts: an update that lands in the middle
of a note does not start it again.

Notes play on **lanes**, one per voice: as many as sound at once in the bake, up
to a limit, unless `lanes` sets the number. A new note goes to a free lane,
chosen so that voices move as little as possible in pitch. With none free, it
takes the lane of a note the groove has already passed, or one that has left the
pattern, then one waiting to glide. Failing that, it is dropped.

A note with a glide has to claim its lane before it starts, since its ramp
arrives on the beat. The bake lists where each ramp may begin
(`crates/modular_mod_core/src/seq/glide.rs`).

## Kits

In a pattern like `` $`bd sd` ``, the words are names of drum hits.
`.kit(['bd', 'sd'])` replaces each word with its lane number, in TypeScript
(`src/main/dsl/miniNotation/kit.ts`). In Rust a hit is a note at 0 V that always
plays its own lane, and the kit has one lane per symbol. `drums.k.sd` is that
lane by name.

It is also a pattern: the same kit with every other hit turned into a rest.
Read as a signal, it is the lane of the kit's own `$cycle`. Its pattern methods
start from those hits alone, and what they return plays through a `$cycle` of
its own.

A hit has no pitch, so a kit refuses `.glide`, `.scale`, `.trans` and `.shift`.
Two hits of one symbol at the same moment are an error.

## Lighting up the playing step

1. Every baked note keeps the spans of the text it came from. A pattern can come
   from several strings (`.struct("x ~ x")` adds one), so each span also has the
   number of its **source** string.
2. The audio thread copies the spans of the sounding notes into a fixed-size
   slot, made for it in advance (`crates/modular_mod_core/src/seq/highlight.rs`).
3. When the editor polls, the engine joins them with what never changes while
   playing: each source's text and all its spans.
4. The editor (`src/renderer/components/monaco/moduleStateTracking.ts`) ties
   each span to a range in the document the first time it sees the pattern, by
   where the run's result says its strings were written, and the ranges follow
   your edits.

## Rules

- **The audio thread reads the bake and never asks a `Pattern`.** Asking can
  allocate.
- **New notation starts in `grammar.peggy`.** A new kind of node then goes in
  both syntax trees, `src/main/dsl/miniNotation/collectLeafSpans.ts` and
  `src/mini/convert.rs`. Rust refuses a payload it does not know.
- **A new note-changing method exists on both sides**: a wrapper in
  `src/main/dsl/miniNotation/index.ts`, and a variant of `SeqPatternSource`
  that `crates/modular_mod_core/src/seq/lower.rs` lowers.
- **Sources are numbered in one order on both sides**: the wrapped pattern's
  first, then those of the method's own pattern arguments. If TypeScript and Rust
  disagree, the wrong text lights up.
- **A new method's name goes in `crates/reserved_member_names.rs`**, or a module
  could take the same name. (`.groove`, `.lanes` and `.velocity` are exempt.)
- **Expansion has a limit.** `!n` and euclidean steps multiply when nested, and
  the bake writes every note out, so `src/mini/convert.rs` refuses a pattern that
  grows past it.
