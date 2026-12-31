# `@shoreline/lang` architecture

`@shoreline/lang` is the one home of the Shoreline language: its parser, its
checks, its lowering to TypeScript, the map from lowered code back to the
patch, and the tools that rewrite patch text. Every other part of the app that
needs to understand a patch asks this package; new syntax and new rules about
syntax go here and nowhere else.

**Covers:** `src/lang/`

Shoreline is TypeScript plus three things:

- **Track labels**: `bass$2: $saw('c2')` declares an audio track named `bass`
  whose value is the signal after the colon. A label on a picture
  (`back: $v.osc(10)`) declares a video track, and a number at its end
  (`echo$1`) says which picture it plays into, 0 to 15. A name at the end of a
  label (`kick$drums`, `dot$shapes`) plays the track into a group: sounds into
  a `$group()`, pictures into a `$v.group()`.
- **Inline bindings**: `$sine(seq := $`c e`)` names a value where it is
  written, like a `const` declared just before the statement.
- **Patterns**: `` $`c e g` `` is mini-notation, an ordinary tagged template
  whose tag is `$`.

## Boundaries

- **Pure ESM, no host APIs.** The package runs in the language server
  (`src/lsp`, an Electron utility process), the main process (`src/main`) and
  the renderer (`src/renderer`), so it uses no Node, Electron or DOM API.
- **Two entry points, both path aliases** (`tsconfig.json`, the Vite and Vitest
  configs):
    - `@shoreline/lang` → `index.ts`: everything but the Prettier plugin.
    - `@shoreline/prettier-plugin` → `prettierPlugin.ts`: the Prettier plugin.
      The index re-exports no `prettier*` file, so the renderer never loads
      Prettier (`src/renderer/rendererImports.test.ts` checks this).
      `requote.ts` needs no Prettier and the renderer imports it by path.
- **No type checking.** The package lowers a patch to TypeScript; the language
  server runs tsc 7 on it. Rules that need types (a bus that is soloed, a
  track name that is already a global) live in `src/lsp`, with their own
  `SL2xxx` codes.

## The pipeline

```
patch text
  │ parseShoreline                          parser.ts
  ▼
ParseResult (Program, comments, broken spans)
  │ validateShorelineAst                    validator.ts
  ▼
ValidationResult (diagnostics, valid tracks, := bindings)
  │
  ├─ lowerShoreline(parsed)                     lower.ts
  │    → language server: tsc 7 checks it; answers map back through the SpanMap
  └─ buildPatchDocumentTree → lowerSlotsForRuntime   slotTree.ts, slotLowering.ts
       → language server: transpileModule
       → main process: executor runs the patch as a whole; PatchPositions maps V8 positions back
```

Beside that line:

- `analysePatch` and `compiledPatch` (`patchRun.ts`) are the steps around
  `lowerSlotsForRuntime` that every run and the tests share: the errors that
  refuse a patch, and its compiled form.
- A **slot** (`slotTree.ts`, `slots/`) is one top-level statement, with an ID
  that survives edits. `readPatchTree` gives the slots of any text. Repeats of a
  statement (`console.log(…)` twice) are numbered in order, so an ID alone does not say
  which is which in another text. `pairing.ts` does: `pairSlots` tells the
  editor, a session, history and a run's locations which statement of one text
  is which of another, and `surePairOf` tells a control which statement or call
  to write in, or that it cannot be sure.
- `buildRunTable` (`runTable/`) reads every call's span and literal arguments,
  so the executor and the panels can name the code a module came from.
- The edit tools (`edits/`, `controls/`, `extract/`, `inline/`, `rename/`) and
  the Prettier plugin parse the patch themselves and return text edits.

## Layout

| Area                          | Files                                                                                                                                                                                                                                               |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Parser and its plugins        | `parser.ts`, `parserInternals.ts`, `acornPlugin.ts`, `colonPlugin.ts`, `typescriptPlugin.ts`, `lenientPlugin.ts`                                                                                                                                    |
| Recovery from broken text     | `statementRecovery.ts`, `statementStart.ts`, `looseRecovery.ts`, `brokenLines.ts`, `brokenText.ts`, `castArrow.ts`                                                                                                                                  |
| AST types and queries         | `ast.ts`, `estreeNodes.ts`, `statementNodes.ts`, `typescriptNodes.ts`, `nodeBase.ts`, `astLiterals.ts`, `nodeQueries.ts`, `walk.ts`                                                                                                                 |
| Scopes and `:=` hoisting      | `scope.ts`, `scopeBuilder.ts`, `oncePer.ts`, `scopeNames.ts`, `hoistAnalysis.ts`, `bindingUses.ts`, `bindingNames.ts`, `runOrder.ts`                                                                                                                |
| Checks                        | `validator.ts`, `diagnostics.ts`, `patchSyntax.ts`, `unrunnableForms.ts`, `trackLabels.ts`, `suffixErrors.ts`, `pictureReads.ts`, `missingMembers.ts`, `videoErrors.ts`                                                                             |
| Lowering and positions        | `lower.ts`, `spanEmitter.ts`, `trackKinds.ts`, `kindSets.ts`, `dslKinds.ts`, `heldValues.ts`, `videoNames.ts`, `trackTypes.ts`, `valueSources.ts`, `sourceMap.ts`, `spans.ts`, `lineIndex.ts`, `slotLowering.ts`, `patchRun.ts`, `compiledPatch.ts` |
| Facts for the language server | `runTable/`, `effects/`, `moduleNames.ts`, `takenNames.ts`, `sends.ts`, `wrongSends.ts`, `trackPlays.ts`, `tsDeclaration.ts`                                                                                                                        |
| Slots                         | `slotTree.ts`, `slots/`, `pairing.ts`, `semanticFacets.ts`, `facets/`                                                                                                                                                                               |
| Edits                         | `textEdit.ts`, `edits/`, `controls/`, `extract/`, `inline/`, `rename/`, `cursor.ts`, `slotPath.ts`                                                                                                                                                  |
| Formatting                    | `prettierPlugin.ts`, `prettierTree.ts`, `prettierShoreline.ts`, `prettierNodes.ts`, `prettierLocations.ts`, `prettierWetChain.ts`, `prettierQuotes.ts`, `requote.ts`, `quoteText.ts`, `statementFormat.ts`, `sameProgram.ts`, `replaceChildren.ts`  |

## Parsing

`parseShoreline(source, { recover = true, cache = true })` returns a
`ParseResult`:

- `program`, `comments` and `source`;
- `broken`: the spans that do not parse, in source order, each with its
  diagnostic, and `tooDeep` where the text nests deeper than the parser can
  go; `recovered` is true when there are any;
- `diagnostics`: one `SL1000` per broken span;
- `grammarErrors`: errors that stop a patch running but not parsing, which
  neither tsc's emit nor V8 would find before a run, such as an abstract
  method outside an abstract class. They are recorded, not thrown.

### The parser

The parser is acorn extended with `@sveltejs/acorn-typescript` and four
plugins (`acornPlugin.ts`):

- **`typescriptPlugin`** reads TypeScript that acorn-typescript does not:
  `const` type parameters of function types and methods, `import()` types
  with options, a cast left of a loop's `of` or `in`; it refuses a default
  value in a signature.
- **`lenientPlugin`** turns off strict mode and redeclaration checks and
  swallows the errors tsc reports itself (`LEFT_TO_TYPE_CHECKER`), so a patch
  gets each error once, worded by the checker. Errors that stop a run but not
  a parse (`REFUSED_RUNS`) go to `grammarErrors`.
- **`colonPlugin`** decides which construct each `:` belongs to: a ternary, a
  `case`, a typed arrow, a type annotation or `:=`. Where the text allows
  more than one, it tries a reading and backs out if it fails. Each top-level
  statement may re-read at most `REREAD_LIMIT` characters; past that, the
  parser stops trying other readings, so nesting that would take exponential
  time is a syntax error instead.
- **`shorelinePlugin`** reads the Shoreline syntax:
    - `name := value` and `name: Type := value` become an
      `InlineBindingExpression`.
    - A label at the start of a statement reads up to its colon, and words that
      TypeScript tokenises specially (except `enum`) can be labels.
    - `$'…'` and `$"…"` become an `InvalidPatternQuote`, so the patch gets a
      useful error and a quick fix instead of a parse error.

After parsing, each top-level `LabeledStatement` whose label is a valid track
label and whose body is one expression becomes a `TrackStatement`. Any other
label stays a `LabeledStatement`, and the validator explains what is wrong
with it.

### Recovery

`parseRecovering` (`statementRecovery.ts`) parses statement by statement.
When a statement fails:

1. The broken span runs from the failure to the next line that starts in
   column 0 with a name and from which a statement parses, or that starts with
   a declaration or a track label. A comment or template that nothing closes
   ends with its line, so it hides no line below it.
2. acorn-loose re-reads the span (`looseRecovery.ts`). Its statements are
   spliced into the program with `loose: true`, at their original offsets.
3. A span too deep to read is kept as text with `tooDeep: true`.

A statement stays whole when it parses up to the token that cannot be read, or
up to the last line before the error that may be new code half typed (it starts
with `/`, `(`, `[`, `+`, `-`, `*` or `in`): the broken span starts there. Each failure tries only these two ends, so
the work stays in step with the text.

So a patch with one broken line still has a full program: completions, hover
and the other tracks keep working. Loose statements carry no types and may
hold placeholder names (`✖`) and missing children; the validator reports
nothing inside them, so broken text shows only its syntax error.

### The cache

A recovering parse is cached by source text (`keepingLast.ts`),
and scopes and hoist targets are memoised per `Program` (`oncePer.ts`).
Results are shared: nothing may mutate a parsed program. Code that parses a
text once, such as a candidate edit or a formatted result, passes
`cache: false`, so it does not push the open patch out of the cache.

## The AST

Nodes are ESTree with TS-ESTree's `TS*` nodes, as acorn and acorn-typescript
emit them, typed by hand in `ast.ts` and the files beside it. The Shoreline
nodes are:

- `TrackStatement`: the label (raw text and parsed parts: mute/solo prefix,
  name, channel or group suffix), the colon's end, and `body`. It exists only
  in `Program.body`.
- `InlineBindingExpression`: `id`, optional `typeAnnotation`, the span of
  `:=`, and `right`.
- `InvalidPatternQuote`: the quoted string after `$`.

`extra.parenStart`/`parenEnd` record a node's outermost parentheses;
`outerRange` reads them, and hoisting and edits rely on them. `walkAst` keeps
its own stack, because a patch's call chains can nest deeper than the
JavaScript call stack.

## Scopes and inline bindings

`buildScopes(program)` returns a `ScopeIndex` that resolves names, lists
references and finds declarations. Each `Binding` has a kind (`const`, `let`,
`function`, …, `track`, `inline`) and, for a name that always holds one value
(a `const`, or a `:=` never written again), its `init`.

- **Track names** are declared in the root scope at the label's name.
- **`:=` names** are declared where `hoistAnalysis.ts` hoists them: before the
  enclosing statement, or inside a block, arrow body or immediately-run
  function that lowering wraps around a braceless branch, an arrow's
  expression body, or a part that may not run (`?:`, `&&`, `||`, `??`, `?.`).
  A `:=` in a parameter's default, a class field, or a loop's condition or
  update is an error, and so is one in a part that may not run whose code
  suspends (`await`, `yield`).
- A track or `:=` name gives way to any other declaration of the same name;
  the validator or tsc reports the clash.

`bindingUses.ts` reports a `:=` name that is written again, read before its
value is set, or declared again in its block, which includes a parameter of the
function or `catch` whose body the block is.

## Checks

`validateShorelineAst` returns the diagnostics, the valid tracks in order (the
first track of each name), and the `:=` bindings.

| Code          | Name             | Raised for                                                                                                                                                                                                                                                                                   |
| ------------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SL1000        | `SYNTAX`         | text that does not parse; forms that parse but cannot run (`unrunnableForms`)                                                                                                                                                                                                                |
| SL1001        | `PATTERN_QUOTE`  | `$'…'` or `$"…"` where a backtick pattern is meant                                                                                                                                                                                                                                           |
| SL1002        | `TRACK_LABEL`    | a misplaced, invalid or duplicate label; a name already declared; a group suffix naming no track, a plain picture, or a group of the other kind; a picture in what is no group; a group cycle; a picture's number past 15. A track or a group that cannot be told has no error for its group |
| SL1003        | `INLINE_BINDING` | a `:=` whose target is not a name, sits where it cannot be hoisted, is written again, or is read early                                                                                                                                                                                       |
| SL1004        | `PATCH_SYNTAX`   | imports, top-level exports, `return` or `await` outside a function, `name: value` used as a value                                                                                                                                                                                            |
| SL1005        | `CONTROL`        | a control whose arguments the Control panel cannot read (`runTable/controlErrors.ts`)                                                                                                                                                                                                        |
| SL1006        | `GENERATED_NAME` | a declaration of a reserved `__sl_` name                                                                                                                                                                                                                                                     |
| SL1007        | `WHOLE_BINDING`  | a `:=` that is a whole statement or a track's whole value                                                                                                                                                                                                                                    |
| SL1008        | `TRACK_CALL`     | a `.track(…)` call that is not a track's whole value, or the call its `.scope(…)` calls are made on                                                                                                                                                                                          |
| SL1009        | `VIDEO`          | a `$v.src(…)` whose number is not a literal 0 to 15, or that no track plays into; a track that may yet be a picture counts (`pictureReads.ts`); a name that the globals, `$v` or a picture lack and that has something to write for it, such as `.out()` (`missingMembers.ts`)               |
| SL2000–SL2004 |                  | raised by the language server, which has types                                                                                                                                                                                                                                               |

`unrunnableForms` is separate from the validator: only a run checks for
it (`patchRun.ts`), since those forms still type-check.

## Lowering

`lowerShoreline(parsed, mode)` writes the patch as TypeScript. Everything is
copied verbatim except what Shoreline adds. For this patch:

```
kick: $tr909.kick($`0 0 0 <0!3 [0 0]>`)
bass$sc: $saw(seq := $`<0 4 9 2>`.scale(KEY(1))).amp($perc(seq))
sc: $group((mix) => mix.comp({ sidechain: kick })).track({ gain: 4.7 })
verb: $bus((mix) => mix.plate())
lead: $sine(seq).track({ sends: [verb, 2] })
```

the `'check'` lowering is:

```ts
const __sl_t0 = __sl_track(0, $tr909.kick($`0 0 0 <0!3 [0 0]>`));
let seq;
void sc;
const __sl_t1 = __sl_track(
    1,
    $saw((seq = __sl_bind($`<0 4 9 2>`.scale(KEY(1))))).amp($perc(seq)),
);
const __sl_t2 = __sl_mixer(
    2,
    $group((mix) => mix.comp({ sidechain: kick })).track({ gain: 4.7 }),
);
const __sl_t3 = __sl_mixer(
    3,
    $bus((mix) => mix.plate()),
);
const __sl_t4 = __sl_track(4, $sine(seq).track({ sends: [verb, 2] }));

export {};
declare const kick: __SlTrackTap;
declare const bass: __SlTrackTap;
declare const sc: __SlGroupTap;
declare const verb: __SlBusTap;
declare const lead: __SlTrackTap;
```

- **Tracks** become `__sl_track(N, value)`, `__sl_mixer(N, value)` for a bus
  or group track, or `__sl_video(N, value)` for a picture. `N` is the track's index in `validTracks`; the
  executor, the language server's track reader and `trackCallSpans` all
  depend on that order. A span's `kind` says what the track reads as, so a run
  knows it before the value exists, and `callsTrack` whether its code shows the
  `.track(…)` it ends with.
- **`:=`** becomes an assignment, with the `let` hoisted to the target
  `hoistAnalysis` chose. In check mode `__sl_bind` keeps a literal's type,
  and a list, object, function or string value given an expected type
  (`lowerShoreline`'s `expectedTypes`) is written `value satisfies
__SlExpectedN`: it is checked as its place expects while its name keeps the
  value's own type. Each distinct type is declared once per scope, so tsc
  compares a value with it once. The language server reads those types from a
  check of the patch (`src/lsp/expectedTypeReader.ts`), carries them across
  edits, and lowers the patch again only when they change. A type that may
  name one the patch declares is kept only once a check finds that, declared
  there, it is still the type it was read from; a value asserted with `as`
  gets none, as an assertion never checks it.
- **A group suffix** (`bass$sc`) adds `void sc;` in check mode, so the checker
  sees the group as used.
- **Broken text** is closed off (`brokenText.ts`) so the rest of the patch
  still checks; its tracks still get their calls and its `:=` names their
  declarations. Text too deep to read is left out.
- **The run** (`lowerSlotsForRuntime`) writes the patch's statements in order,
  as they are, without its types and the check-only parts: `__sl_bind`, `void`
  group uses, `export {}` and the `declare` lines. What gives a module its ID
  is the name it is made under, so a value goes in `__sl_in(name, () => value)`,
  and a statement that is not one value, like an `if` or a destructuring
  `const`, between `__sl_enter(name)` and `__sl_leave()`.

### Track names never wait on inference

Each track name is declared with a fixed type, so tracks can read each other,
or themselves, in any order without tsc having to infer one track's type from
another's. `trackTypes.ts` declares a bus's name a `BusTap`, a group's a
`GroupTap`, a picture's a `VideoTrackTap` and any other a `TrackTap`. While the first
step of a track that builds on itself is typed (`trail: trail.`), its name is both, so
the members of a sound and of a picture are offered. While the patch
uses `$scopeXY`, which no patch has, the name of a track whose kind cannot be told is
an `any`, so that what `$scopeXY` makes has one error, wherever the patch keeps it.

`trackKinds.ts` tells the kind from how the value is written. A value has a kind
when it has it however it ends: each branch of a `?:`, `&&`, `||` or `??`, and
each `return`.

- **A bus or a group** is a call of the global `$bus` or `$group`, or its
  `.track(…)`.
- **A group of pictures** is a call of `$v.group`, or its `.track(…)`. Its track
  is a picture like any other, and lowers as one. Only the checks and completions
  of what a label ends in ask which it is (`isPictureGroup`, `canBePictureGroup`).
  It keeps its kind through a mistake such as `$v.group().hue(0.2)`, so the
  tracks in it have no errors of their own.
- **A picture** is
    - `$v.time`, or a call of a `$v` function that gives one;
    - `$scopeXY`, or a call of it, though no patch has it;
    - a channel (`.r`) or the `.track(…)` of a picture;
    - a call of a method only pictures have (`.hue(…)`), on anything but a library
      (`$mi`, `Math`) or an object of the patch's own;
    - a call of a method that sound has too (`.add(…)`), on a picture, or with one
      on a value that cannot be told. On a sound that the DSL surely makes, such as
      `$saw(1)`, it is a sound whatever it is given, so the error is on the picture.
      `videoNames.ts` lists these, and a test keeps the list whole as modules
      are added.

    A method name that the patch gives a function of its own, as in
    `{ color: (n) => $saw(n) }`, tells a picture only when it is called on one.

- **Names and functions** are followed: a `const` or `:=` name, a function of the
  patch with its parameters bound to the kinds of its arguments, and what
  `.pipe(fn)` and `.reduce(fn, init)` get from theirs.
- **A track's name** is a picture when the track's value is one, whichever line
  the track is on, a group of pictures too. The name of a bus or a group is its
  sound.
- **A written type** makes a value a picture, and only the lib's `VideoSignal`,
  `VideoFile`, `VideoGroup`, `VideoTrack` or `VideoTrackTap`: `v as VideoSignal`
  tells what a `let` does not.

The reader never asks tsc for a type. It keeps the set of kinds that each value
can have (`kindSets.ts`). A function that calls itself, or tracks that read each
other, start with no kinds and are read again until nothing is added, and each
function is read once for each set of argument kinds, so the work stays in step
with the text. Sets only grow, and all tracks are read together, so a track's kind
never depends on which one is asked about first. Three rules settle a loop of
tracks, in this order:

- What makes a picture or a sound in the loop is read as anywhere else.
- A track that then still leads only to itself is a picture when one of its methods
  is given one, as in `trail: trail.add($v.shape(0.1))`, which builds on its last
  frame, or when it calls one that no sound's name has, as in `trail.scale(1.02)`.
- A loop with nothing that tells its kind (`a: b`, `b: a`) cannot be told, and plays
  as sound.

When a value can be a bus, a group or a picture but the reader cannot tell (a
`let`, an item of a list, a ternary between a bus and a signal), the value goes to
`__sl_track`, whose parameter type refuses it, and the run refuses it with the
same message (`unwrittenKindMessage`). It also refuses each picture in a list, which
is always one of sounds. `__sl_video` refuses a value that is no
picture, unless an error inside the value already says why.

### Generated names

Lowering uses names that start with `__sl_` (values) and `__Sl` (types). The
prelude (`SHORELINE_PRELUDE_DTS`) declares them for the checker; the language
server writes it beside the library declarations, so they stay out of docs
and completions. The validator refuses a patch that declares one, and
`GENERATED_NAMES`/`GENERATED_WORDS` let the language server replace them in
tsc's messages with the words a musician sees (`__sl_t3` becomes `verb`,
`__SlBusTap` becomes `BusTap`).

## Positions

Lowered code and the patch are tied by a TypeScript 7 `SpanMap`
(`spanEmitter.ts`):

- **Verbatim** segments copy patch text one to one; **atoms** stand for a
  whole range (an invalid pattern quote's backticked form). Each segment
  carries the editor features it answers (hover, completion, rename, …).
- Generated text has no segment. An answer inside a track's generated call
  maps to its label (`loweredToPatch`).
- `projectOriginalPosition` maps an editor position into the lowered code;
  `toPatchSpan` maps a checker span back.

At run time, `PatchPositions` (`sourceMap.ts`) maps a V8 line and column back
to the patch: through the transpiler's source map to the lowered code, through
the SpanMap to the patch, then to an editor line and column. V8 counts lines
as TypeScript does (`V8LineIndex`, which also breaks at U+2028 and U+2029);
the editor does not (`LineIndex`). The executor wraps the patch in one line of
code before running it, and subtracts that line.

## Facts for the language server and the run

- **Run table** (`runTable/`): every call's span, the offset V8 names it by
  (`callAnchor`), its kind and its literal arguments by parameter name; which
  literals a template's text came from; the Control panel's calls, and
  `SL1005` for the ones it cannot read. A patch with control errors does not
  run.
- **Effects** (`effects/`): what code can change, create or run when it runs,
  following the patch's own functions. Extract and inline use it to decide
  whether moving or copying code changes what the patch does.
- **Run order** (`runOrder.ts`): which parts of a node may be skipped, run
  late, or suspend. Hoisting, `:=` checks, extract and inline share it.
- **Sends** (`sends.ts`, `wrongSends.ts`): reads a `sends` option's entries,
  and finds every wrong entry where tsc reports only the first.
- **Names** (`moduleNames.ts`, `takenNames.ts`): which module a call names in
  either of its forms (`$lpf(x)` or `x.lpf()`), and the track names that clash
  with globals.

## Edits

Every edit tool starts from the current text, parses it, finds its target, and
returns `SourceEdit`s (`textEdit.ts`): spans of UTF-16 offsets with their
replacement text, applied together and never overlapping.

### Undo in a session

`undone` (`edits/undone.ts`) says what undoing a step leaves where others have
changed the text since. It is given every character that is there or was, in
order, with who wrote it and who took it out (`UndoneChar`), and answers in six
steps:

1. **What was only put back is as if nobody touched it** (`edits/retold.ts`):
   what others took out and wrote again, whether the step wrote all of that or
   only part, and what the step moved, which stays
   where it is if others have changed it there. A call has its options once, so
   ones that come back beside new ones go in the same braces, with what others
   gave a value anew left as they have it (`edits/doubledBraces.ts`). A value that
   comes back is right beside the one that took its place, where others wrote
   between the two (`edits/inPlace.ts`), and an option that comes back right beside
   another has a comma between them, though that went before the step
   (`edits/apart.ts`). Whole lines that come back where others wrote a statement
   since are not written over: they are beside it, with a line break between, or
   in front of it if it is on both sides of them (`edits/backLines.ts`).
2. **What others made theirs stays** (`edits/theirs.ts`): the word, the entry, the
   module or the statement that they wrote in, whole. So does a call around code
   that they replaced. A method goes, whatever they put before it. Of an options
   object, only the braces around their entries stay.
3. **What is left of the rest goes** (`edits/strays.ts`): the undo brings back
   nothing that others have taken out part of or written over since, and none of
   their own code whose surroundings are gone. What is left of a call that someone
   took from around it can still have back what it had.
4. **One comma stands between each two entries** (`edits/seams.ts`), and a line
   break between a comment and code that was on another line, unless someone broke
   that line since. It looks only where code meets that was apart. Whether the two
   make one entry or two is what a text that had both says, so everything else is
   just as it was typed. An update of one performer's edits uses it too.
5. **Entries that come back have braces around them**, if theirs are gone: those
   of the options beside them, or new ones (`edits/braces.ts`).
6. **What this would spoil waits as it is** (`edits/spoiled.ts`): code that
   could not play then, though it can now, or a word that nobody wrote, as `25`
   from a `2` and a `5`, but for what is left of a track's name. Only what the step
   did in the least code around that waits: the word, then the entry, the method or
   the argument, and all of the statement last. Code in comments counts as if it
   had no marks, but for a comment that comes back as it was, which can be a
   note. The marks of a track that is commented out all wait together. Code that
   could not play before the step comes back so where nobody else wrote in its
   statement since, so one's own half-typed code is undone key by key.

What waits goes along with the step before it, so a line that was deleted key by
key comes back even if someone typed right after it. So does what was typed in
place of code that the step before deleted, once others wrote right beside it:
their code needs the older one then (`madeWithOlder` in `edits/inPlace.ts`).

Only step 6 parses the text: `codePieces.ts` divides any text into words,
strings and brackets, and `edits/listParts.ts` those into lists and entries,
which `edits/entries.ts` finds the names of for a session to tell what moved. As
in recovery, a track label or a declaration in column 0 starts a statement,
whatever the line before leaves open (`statementStart.ts`). So does any name there
after a bracket that nothing closes.

What parses and yet cannot play, such as the same option twice, `misfits.ts`
finds. The updates of a session look for that too. A function of the patch's own
can take and give anything, so what a call cannot have goes for modules and their
methods alone.

### Live UI panels

The renderer calls these directly, with the target found by an anchor offset
the editor tracks as the text changes:

- **The two mixers** (`edits/trackSourceEdit.ts`, `edits/trackSendEdit.ts`,
  `edits/mainSettingEdit.ts`): mute and solo rewrite the label's prefix. The
  faders, the knobs and the blend menu edit `.track({…})`, adding it when missing,
  and send dials set, add or remove one bus in its `sends`. `trackKindOf` tells
  whether the code has a sound or a picture there, so an option is only written on
  what can take it, whatever the control showed when it was drawn. Code that can be
  either, such as a half-typed value, takes the options of both. An option back at
  its normal value is removed, or written out where a spread may hold another. A
  value whose `.track(…)` its code does not show is left alone (`fromTrack`). The
  Main faders rewrite or append `$setMainGain` and `$v.setMainOpacity`, and tap
  tempo in the header does the same to `$setTempo`.
- **EQ** (`edits/eqSourceEdit.ts`, `edits/eqLaneEdit.ts`) and **keyframes**
  (`edits/keyframesSourceEdit.ts`): add, remove and rewrite sections, lanes
  and keyframes, keeping each entry in its shortest form.
- **Controls** (`controls/`): find `$slider`, `$btn`, `$toggleBtn` and
  `$cGroup` calls, read their static definitions without running the patch,
  and re-find a control after edits.

A panel edit returns `{ ok: true, edit }`, or `{ ok: false, reason }` where
the reason is `stale` (the code no longer has the shape the panel shows),
`skipped` (a value is not a literal the panel can write) or `unsupported`.

### Keeping the user's code

- A list keeps its layout: one element per line stays one per line, and an
  inline list stays inline until it no longer fits the print width.
- Comments stay with the element they follow; an object holding a comment is
  never re-flowed.
- Inserted text uses the patch's own line breaks and Prettier options
  (`CodeStyle`).
- In broken text, an edit takes its offsets from a strict re-parse of the
  text it changes (`edits/strictParse.ts`), never from the loose tree's
  guesses.
- A list edit leaves one comma between each element it touches, adding a
  missing one and dropping extras, with comments kept on their side
  (`edits/separatorRepair.ts`).

### Refactors

Extract (`extract/`) and inline variable (`inline/`) compute their edits here;
the language server re-lowers the result and offers the refactor only when tsc
agrees the types still hold. Rename takes its edits from tsc and checks only
the new name here (`rename/`): one word, no generated name, and a valid,
unused name for a track. A name that is taken or that leaves an error is
written all the same, and its errors show as usual.

### Formatting

The Prettier plugin parses with `recover: false`, adapts the tree to the shape
Prettier's estree printer expects (`prettierTree.ts`, `prettierShoreline.ts`),
and prints Shoreline's own syntax around it: labels, `:=`, raw pattern quotes,
and `.wet(…)` kept on the line of the call it mixes. The language server's
formatter (`src/lsp/formatting.ts`) runs Prettier with the plugin and keeps
the input unchanged unless the output is the same program (`sameProgram.ts`:
the same tree, comments and names, ignoring layout).
`statementFormat.ts` cuts a patch into statements that can be formatted alone,
for formatting what a refactor or quick fix changed.

## Invariants

- Parsed programs are shared; never mutate one.
- `TrackStatement`s exist only at the top of a program.
- In both lowering modes, SpanMap segments are in order, never overlap, and
  a verbatim segment copies exactly its patch text; every name and expression
  of the patch maps to the lowered code and back (`__tests__/spanMapChecks.ts`).
- A track's declared type is read from how its value is written, never
  inferred.
- `__sl_` and `__Sl` names are reserved.
- An edit never changes code it does not mean to: formatting proves the
  program is the same, refactors are re-checked by tsc, and panel edits refuse
  code they cannot write exactly.

## Changing the language

- **New syntax:** extend `shorelinePlugin` (or the loose parser in
  `looseRecovery.ts`, so broken text still reads it), add its node to
  `ast.ts`, lower it in `lower.ts` with segments that map every patch
  character it copies, and print it in the Prettier plugin. Then teach
  `sameProgram.ts` its canonical form.
- **A new check without types:** add a code to `DIAGNOSTIC_CODES` and raise it
  in `validator.ts` (or its own file, called from there). A check that needs
  types belongs in the language server.
- **A new panel edit:** build it on `edits/listEdits.ts` and
  `edits/strictParse.ts`, return a `SourceEditResult`, and refuse what it
  cannot write exactly.

Tests live in `__tests__/`, one file per behaviour; the type-level tests run a
real tsc 7 through `__tests__/tscHarness.ts`.
