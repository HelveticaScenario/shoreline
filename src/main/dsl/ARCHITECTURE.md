# Patch run architecture

A run turns the text of a patch into a playing update. The main process has the
text compiled, runs the result as JavaScript, and collects a **patch graph**:
plain data listing modules, their parameters and the cables between them. It then
matches that graph to the one playing and hands it to the engine.

**Covers:** `src/main/dsl/`, `src/main/appliedPatchState.ts`, `src/main/bufferSwitch.ts`, `src/main/enginePlacement.ts`, `src/main/executeResult.ts`, `src/main/patchSimilarityRemap.ts`, `src/main/patchSubmission.ts`, `src/main/patchUpdateRetry.ts`, `src/main/playbackCandidateValidation.ts`, `src/main/playingPatch.ts`, `src/main/runActivity.ts`, `src/main/sessionPatchStaging.ts`, `src/main/slotRunCommit.ts`, `src/main/slotRunExecution.ts`, `src/main/slotRunHost.ts`, `src/main/slotRuns.ts`, `src/main/standingRuns.ts`, `src/main/submittedRuns.ts`

Four neighbours have their own page: [the language](../../lang/ARCHITECTURE.md)
(parsing, lowering, slots), [patterns](../../../crates/modular_pattern/ARCHITECTURE.md)
(`miniNotation/`), [video](../../renderer/video/ARCHITECTURE.md) (`video/`) and
[sessions](../session/ARCHITECTURE.md).

## From text to a committed update

The `DSL_EXECUTE` handler in `src/main/app.ts` starts a run, and
`src/main/slotRuns.ts` wires its steps together:

1. **Stamp.** The engine gives the run a number. Control moves made after it are
   applied over the new patch, so it must come before the compile.
2. **Decode.** Samples, drawings and video sound the text names load on worker
   threads (`src/main/slotRunExecution.ts`). A load cannot be stopped, so a run
   that replaces one still loading the same file joins that load.
3. **Check and compile.** `patchExecution.ts` has `@shoreline/lang` check and lower
   the patch. The language server strips the types
   (`src/main/languageService/compileRequests.ts`).
4. **Run.** `executor.ts` runs the JavaScript and builds the graph.
5. **Validate.** The engine checks the graph. An error names the line its module
   came from.
6. **Place.** `src/main/enginePlacement.ts` matches the graph to the playing patch.
7. **Prepare.** The engine builds the modules on a worker thread. If another update
   starts playing meanwhile, state would come from the wrong modules, so the run
   places and prepares again, up to a limit (`src/main/slotRunCommit.ts`).
8. **Commit.** The prepared patch goes to the audio thread, to play at once or on
   the next bar or beat.
   An update that lands while one is sent to play at once makes main send that one
   again, starting from the parameters and the mixer the engine holds for it, so
   the moves and clicks it took stay (`src/main/patchUpdateRetry.ts`).

`patchRuns.ts` lets one run wait at a time. A newer run, a stop or a change of
workspace ends the waiting one.

An error or a refusal in any of these leaves what plays as it is: a patch is updated
as a whole or not at all.

In a session, the host first checks a run without playing it
(`src/main/playbackCandidateValidation.ts`). Every computer then does steps 1 to 7,
and waits for the host to set the bar (`src/main/sessionPatchStaging.ts`).

## The sandbox

`executor.ts` runs the patch in a `node:vm` context on the main thread, with a
time limit so that an endless loop cannot freeze the app. Loading a file counts
toward the limit, which is why files are decoded first. The functions a patch gives
`$setEndOfChainCb` and `$v.setEndOfChainCb` run after the script, as the graph is
built, in what is left of that time (`timeLimit.ts`). The pictures are built first,
so `$v.toCV`, `$v.preview`, a first read of a file's `_playhead` and what sets their
Main are errors in `$setEndOfChainCb`.

The context has its own **realm**: its own `Array`, `Object` and `Error`.

## Building the graph

- **Factories.** `factories.ts` makes one function per module from the engine's
  schemas. A call reads its parameters, loads the files they name, asks the engine how
  many lanes the module has, and adds it to the `GraphBuilder`.
- **Collections.** A factory returns a collection, an ordered set of lanes, which
  writes cables when passed to another module (`GraphBuilder.ts`).
- **Chain methods.** Every module whose first input is a signal is also a method:
  `sig.lpf(…)` is `$lpf(sig, …)` (`chainModules.ts`).
- **Contextual outputs.** A module with several outputs stands for whichever fits the
  input it is plugged into: a gate input takes the gate. `outputResolution.ts` picks
  it and records the choice for the editor's hints.
- **Deferred outputs.** A track may read one declared later. Until `toPatch()`
  finishes the graph, such an output is a placeholder.

## Module IDs and carried state

An ID is made of the top-level name the call runs under, the module's type, and a
count: `bass/$saw-1`. The lowered code tells the builder which name is active, so an
edit to one track does not renumber another's modules. Patches cannot choose IDs.

The engine gives each new module the state of the old one with the same ID, such as
its phase, unless told that the ID changed. `src/main/patchSimilarityRemap.ts`
works out those changes:

1. A name that is gone was renamed to a new one whose modules are alike as a whole,
   wherever they are written. Two that are equally alike go in the order they are
   written. The steps below count a renamed track under its old name.
2. It compares modules of the same name and type by their parameters and by what
   reads them, and picks the best set of pairs.
3. Named modules left over are compared across names, so a module moved into a new
   const keeps its state. State never moves between two names that both patches have.
4. A weak match, or in steps 2 and 3 one barely better than the next, is dropped.
   A module of a renamed track then goes by its count, as the engine does for an ID
   that stays.

The graph keeps its new IDs and carries the old-to-new pairs beside them. Matching
happens only within one buffer. Playing a different buffer skips it and restarts
the clock (`src/main/bufferSwitch.ts`).

## Finding the code behind a module

Each factory call reads the JavaScript stack to find the patch's own frame
(`captureSourceLocation.ts`). `PatchPositions` in `src/lang/sourceMap.ts` turns that
into an offset in the patch. The offset gives an error its line, and places scopes
and panels beside their code. It also finds the call's literals in the run table.
The run's result gives the spans of its patterns' literals to the editor, so that
notes can light up as they play.

A session run plays merged text that may differ from the text in the editor.
`slots/locationRemap.ts` keeps every other location as it ran and moves it onto the
text the editor holds, each time that is asked for. The pattern spans stay in the text
that ran and come with it, and the editor carries each step onto its own text
(`src/renderer/components/monaco/stepAnchors.ts`). An error names the editor's line
from the start (`slots/errorPlaces.ts`), so nothing rewrites a finished message.

## Tracks, buses and groups

A label hands its value to the builder (`trackLabelRuntime.ts`). `toPatch()` in
`GraphBuilder.ts` then builds the audio mixer:

```
track signal → pan and gain → mute gate ─┬→ its group's mix, or the output channels
                                         └→ every bus, through a send level
output channels → $setEndOfChainCb → main gain → ROOT_OUTPUT
```

- Every track but a bus sends to every bus, at zero where the patch names no send,
  so a send dial works from its first move.
- A track built from a bus's audio would feed the bus into itself, so
  `busFeedback.ts` refuses it.
- The graph lists each strip's mute and solo (`mixerSpec.ts`), and the engine
  decides from them which gates open.
- A label on a picture hands it to the video builder instead
  (`video/videoTracks.ts`). It has a strip in the same graph, but no modules
  beyond those of the signals its `.track()` options follow. The run lists its
  strip for the video mixer, in `videoStrips`, and that of Main after them, each
  with the blend and levels that the engine holds by then
  (`src/main/executeResult.ts`). Its name reads as the track's
  picture (`video/VideoTrackTap.ts`). `$v.group()` is a `VideoGroup`, not a
  picture, so that nothing but a label shows it. Which tracks play into it is
  settled once every label has run.

## Controls

`$slider`, `$btn` and `$toggleBtn` (`controls.ts`) each make a module whose ID comes
from the control's label and group. A move reaches a patch in two ways:

- The engine rebuilds that one module, with no run. The move names the buffer whose
  control it is, and main drops it once another buffer's patch plays, as that patch
  can have a control of the same name.
- The renderer rewrites a slider's or toggle's literal in the text, so the next run
  starts from the new value.

The Control panel reads the text alone, so `controlPlacement.ts` refuses a control
whose group the text does not show.

## What is remembered about the playing patch

Main keeps the update that plays and those it sent since. Some may be waiting or
cancelled, so the IDs the engine reports decide which is playing.

| Record                          | Holds                          | Used for                                                                                                      |
| ------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| `src/main/appliedPatchState.ts` | The graph and its buffer       | Matching modules; noticing a change of buffer                                                                 |
| `src/main/submittedRuns.ts`     | The run's result, and its text | Hosting what plays (`src/main/playingPatch.ts`); showing it in a reloaded window (`src/main/standingRuns.ts`) |

Control moves are written into that text too (`src/shared/playingControls.ts`), so it
says what is heard. So are those made while a run compiles, or while a session's
patch waits for its run, which the engine applies over the patch, unless the run
switches buffers. The renderer cannot know which moves a session's patch took, so the
result of its run says what it plays. Every result shows the mutes and solos the
engine holds for its update (`src/main/executeResult.ts`). Whoever records a run,
writes a move into one or clears them does it through `src/main/playedRuns.ts`, which
tells [history](../history/ARCHITECTURE.md) when what plays changes.

## The editor's type library

`typescriptLibGen.ts` writes the TypeScript declarations the language server checks
patches against, and an index from each name to its Docs page. Module signatures and
chain methods come from the engine's schemas. The types of collections, tracks and
buses are written by hand in `libGen/`, so a new method on a class in
`GraphBuilder.ts` needs its declaration there.

## Rules

- **Record an update only once the engine has accepted it.** Otherwise the next run
  is matched against a patch that never played.
- **IDs must not depend on unrelated code**, or an edit elsewhere could cost a
  module its state.
- **Never test a patch's value with `instanceof` a built-in class.** It comes from
  another realm, so the test fails. Use `Array.isArray`, or `isPlainObject` from
  `plainObject.ts`.
- **Give every new record with a location to `slots/locationRemap.ts`.** Otherwise it
  points at the wrong code in a session. An error message gets its line from
  `lineSuffix` or `atLine` (`captureSourceLocation.ts`) for the same reason.
- **Add modules through `buildModule`.** It removes the module if the call throws,
  since a patch may catch the error and play on.
- **A module's name and a collection's method cannot clash.** List a new method in
  `crates/reserved_member_names.rs`, where the module macro checks names.
