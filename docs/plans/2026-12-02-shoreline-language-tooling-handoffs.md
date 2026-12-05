# Wave 3 hand-offs

From the wave 1 and wave 2 gates.

## Wave 2 gate

- C2: move trackSemantics.ts to withChecker. This also fixes patches that start with a byte order mark or hold half an emoji. A failed tsc check must not become an empty list. The version check in diagnostics.ts repeats the one in server.ts.
- C2: drop tsc errors that overlap SL1004, lie in broken statements, or map to an empty place. Hide the extra errors for name clashes. Widen the `__SlTap<[^>]+>` pattern to every `__Sl...` name, including nested ones. Fix the comment that says noImplicitAny is false. Decide whether control errors show while editing.
- E1: use splitTrackPrefix/parseTrackLabel for labels (tech18), drop '$' as a trigger (F156), and take built-in assets from src/shared/builtinAssets.ts and builtinDx7.ts.
- E2: docRewriter.ts's __SlTap pattern is out of date, hover on a `:=` still shows `let x: any`, use src/lang/requote.ts (F112), pass a SpanMapFeature to mapVirtualRangeToOriginal (lang24), and do not promise a peek for console, Math, string and Array members (F64).
- F1, F2, F3, G: switch to services.checker.withChecker. F1-F3 also use formatChangedStatements (F65). Code actions reach Monaco through the shoreline.applyCodeAction command, and only edits to the asked document are offered. G uses docs.mapOffsetSince.
- H: read RunTable and CompiledPatch and delete the old analyzers. Keep the run-time placement check against runTable.controls. Send uri and version with each compile. Call lspSupervisor.updateRunRecords, and tell Main when a patch closes (F170). Delete messageAsPatch. Make the compiler refuse emit errors. Fix or drop the unused __sl_track arguments (lang16). Split KEYFRAME_DECLARATIONS. Leave libGen/** and libErrors.ts alone.
- I1: pass cache: false in withRepairedSeparators (listEdits.ts, F151) and update the acorn-loose comment in extractControls.ts.
- I2: fix the effect-event comment in codeFormat.ts (F171).
- Owner of editorMenuItems.ts: docs examples still offer references and symbols, which they do not answer (D19).
- A1 leftovers: `<T>(arrow)` is read as a generic arrow, so the tree lacks the cast (castArrow.ts works around it), and one set of types is lost in `<any>(<T,>(x) => x)`. Enum members such as `['a'] = 1` and tracks such as `a: function(){}` are refused. A bad `for await` gives a vague message.
- A2 leftovers: a few random ternary patches (4-13 per 60,000-100,000) lower to text TypeScript cannot parse, cause unknown. readBrokenText treats an unclosed backtick differently from the parser.
- S2: the scope builder overflows on one chain of 1200 calls, and base handles 2000. H: nested templates can make the run table grow exponentially.
- J1 in the real app: an out-of-memory crash in the server shows no error box, status pill during a restart, rename refusal, code actions, Peek and hover in docs examples, and tsc and its folder gone after quit.
- J2: changelog (top-level return, status pill, keybindings checks, errors left to TypeScript), docs on typed `:=` and naming, scripts/README.md, and typeDocs.ts line 81 (write `for (const v of voices) v.scope()`).
- J3: F96 and the old bridge calls (getApi, getSyncedApi). Remove the @shoreline/prettier-plugin alias from vite.renderer.config.mts and vite.main.config.mts if unused. New renderer code imports plain 'vscode-languageclient'.
- Plan owner: decide whether import.meta needs an editor error. Record that A2-5 changes the D6 rule to 'every cycle holds at least one fixed track', and that buildDeclarations takes Schemas, not readonly ModuleSchema[].
- Coordinator: 12 leftover `node -e for(;;);` processes (pids 72472-72476, 72478, 86825-86830) still load the machine. I did not start them, so I left them.

## Open items reported by packages

- A1: No reported problem is open.
- A1: Choice to note: a `:=` that does not parse keeps code SL1000 with the `:=` message. D12 allows only SL1000 inside a broken statement, and the executor treats other codes differently.
- A1: Still read differently from TypeScript, as before this work: an arrow with a block body followed by a ternary, such as `() => { k: n } ? a : b`, parses here. TypeScript should report it on the lowered text.
- A3: F138 (error code, last step): SL1005 is not in DIAGNOSTIC_CODES yet. That list is in src/lang/validator.ts, which A2 owns.
- B: F132 (formatDsl has no caller outside tests): src/shared/dsl/**tests**/referenceDocs.test.ts still imports it from src/lsp/formatting.ts, and that file is not mine. My tests all use the new helper, so for the moment formatDsl exists twice. The handoff removes the copy.
- C1: process27: not fixed here. The cause is in diagnostics.ts (C2). I tried the fix below in a private copy, with a track added to both 'without tsc' tests, and they passed. I left the live tests alone, since they would fail until C2 lands the fix.
- C1: C1-removed-request: not fixed here. The request must stay removed (D15 allows only shoreline/formatStatement as a custom request), and the two test files are not C1's. The same 9 tests still fail. Exact replacements are in the handoffs.
- C1: F165, small leftover: two cases are still trusted. One is a record for an open patch whose run was never compiled through this server with a URI. The other is an old run's record that arrives after a new run of the same version has compiled.
- D1: F170, small part: if a patch is closed and reopened in the same window and the server then crashes, Main still sends that patch's old records. The list also grows by one entry per patch run until the window reloads. Main is never told that a patch closed, so this needs another package (see handoffs).
- E3: tech45: E3's part is done: generateLib.ts writes docs-index.json from the same data as the lib. The unread session copy remains. It is written by src/lsp/sessionDir.ts, which plan section 3 gives to C3. I searched src, scripts and e2e again: only sessionDir.ts and its own test use that copy.

## Left after the wave 3 gate

- J3: src/lsp imports from src/renderer: listEdits.ts and its helpers, and applyTextEdit, asTextEdit and TextEdit in inlinePanel/sourceEdit.ts. Move them to src/shared/dsl. Keep one edit shape, because listEdits.ts has its own applyEdit.
- J3: renameTypes.ts has its own check for new type errors, much like EditChecker in extractCheck.ts. Share one. Also, rename counts errors by kind, so adding one error and removing another of the same kind gets through.
- J3: put `snapshot` on CheckerContext so checks of an edited text need no second snapshot.
- J3: formatChangedStatements in formatting.ts parses the whole patch again for each changed statement. Inlining a name with hundreds of uses takes 2-3 s.
- J3: extractEffects.ts and the inline*.ts files each work out what code reads and changes. Consider one shared version.
- J3: remove the @shoreline/prettier-plugin alias from vite.renderer.config.mts and vite.main.config.mts. Both bundles built without prettierPlugin.ts. I was not allowed to edit those files.
- J3: F96 and the old bridge calls (getApi, getSyncedApi), from the wave 2 gate.
- J3, optional: move PATTERN_TYPES to src/shared/dsl/libTypeNames.ts. Turn off tsc's auto-import suggestions if it allows that. Share keyframe entry reading between keyframesLiterals.ts and keyframesSourceEdit.ts. Share one control key helper between findControl.ts and extractControls.ts.
- H or J3: SYNTH_UPDATE_PATCH in src/main/app.ts does not cancel a waiting run, and the renderer does not use it. Remove it or route it through PatchRuns. Losing the audio device (audioDevicePoll.ts) does not cancel a waiting run either.
- src/lang: buildRunTable and scopeBuilder overflow on very long call chains. Diagnostics catch this and show SL2000. A chain of 1,500 calls shows no hints, and base handled 2,000.
- A1: parseShoreline throws on `const x = "\u{110000}"` even with recover: true. A broken track with a typed `:=`, such as `lead: v: any := x! )`, is not recovered. unwrapAssertions does not see through `f<number>`. The earlier A1 and A2 leftovers also stand.
- Plan owner: the two compilers still differ on 13 of 4,121 test patches. One is valid TypeScript: two namespaces with the same name that share exports. Decide whether to accept these.
- Plan owner: the server compiler also refuses code Node cannot run, such as `module Foo {}` or `override` with no parent class. Confirm this is wanted.
- Plan owner: liveui19 is only partly met. The 50 ms wait works, but one control read takes about 5-12 ms against a 1 ms target. Record it as a budget change or plan a faster read.
- Plan owner: decide whether patch names starting with `__sl_` should be an error, and whether import.meta needs an editor error. Record the changed D6 rule and the buildDeclarations parameter.
- Plan owner: accept or fix what packages left open. F18: control fixes are missing at about 5% of base's places in broken text. Mixer: some broken tracks are refused, and `lead: x['track'](...)` can get a second .track(). Extract and inline refuse some safe cases on purpose. Several wrong sends in one option may show one at a time. Spreading a taken name after SL2001 still shows an extra error. `:=` names show `let freq: any` in the completion list.
- J1, in the real app: ':' opens the MIDI list; accepting a path replaces the string and its closing quote; the $group list after `bass$`; rename refusal messages; code actions; Go to Implementation; the docs example menu and Peek; drags in all panels; status pill; tsc and its folder gone after quit; F15 on real Windows; bring back output-hints.test.ts. e2e tests that wait for the old 150 ms write can wait one frame.
- J2: changelog entries for the bus and send messages, control errors (SL1005) while editing, SL2000, quick fixes, inline and extract, panel drags as one undo step, and path and MIDI completion. Check that no text says every TypeScript error still lets a patch run. Fix typeDocs.ts line 81 (`for (const v of voices) v.scope()`). Write the docs on typed `:=`, and scripts/README.md.
- Plan owner: record the new files wave 3 packages own: wrongSends.ts, takenNames.ts, moduleItems.ts, siteTables.ts, uri.ts, tscQuery.ts, outline.ts, renameMembers.ts, the extract* and inline* files, and src/shared/dsl/transformPatch.ts and unrunnableForms.ts.
- File size: new code files a little over 400 lines are signalSites/channelReader.ts (441), lang/scopeBuilder.ts (441) and lang/lower.ts (447). Several tests are too, the largest being signalSites.test.ts (650) and server.test.ts (627). executor.ts, factories.ts and GraphBuilder.ts are still large.
- Whoever upgrades Electron: stripTypeScriptTypes' transform mode is missing from the Node 26 types. The cast is in src/shared/dsl/transformPatch.ts, and both compilers need it.
- No test covers usePatchRunner ignoring a cancelled result.

## Owner requests during wave 4

- The branch adds far more code than the owner expected. No duplicate code may remain unless a written reason justifies it. This covers copied code and also two pieces of code that do the same job in different words. J3 starts this; a dedicated audit follows it.
- Only good unit tests may be added. A dedicated audit follows J3.
- J3: `contains` (extractScope.ts), `holds` (inlineMeaning.ts) and `containsSpan` (tscQuery.ts) are the same function. Also `virtualPatchUri` and `virtualDocUri` (sessionDir.ts), repeated runs in quickFixes.ts and spellingFixes.ts, hover.ts and rename.ts, astLiterals.ts, codeWriter.ts and mixerSourceEdits.ts, and the EQ and Keyframes panel controllers, setups and runtimes.

## Owner decisions during wave 4

- The compiler rejects code that cannot run (`module Foo {}`, `override` with no parent class). Confirmed.
- liveui19: accepted for now. The owner will try the Live UI by hand.
- FINAL import decision (the owner corrected an earlier message; ignore any report or edit that follows the opposite): importing is not supported, so every import is one clear error in the editor and the same error stops a run, in both compilers. This covers `import … from`, `import type`, `import x = require()`, dynamic `import()`, import types (`import('x').T`) and `import.meta`, at any depth. `import x = N.y` is a namespace alias, loads nothing and stays allowed, as D3 says. Completion offers no imports. J3 does this with tests, undoing any edit made for the opposite; the review checks it.
- `__sl_` names: the owner accepts disallowing them if needed, but would rather not. J3: make one clear editor and run error only when a patch declares such a name (variable, function, parameter or track); uses elsewhere, such as property names and strings, stay allowed. If avoiding collisions is simpler with no error, do that instead.
- Package R, owner decision, replaces D8: remove the backup compiler (localCompiler.ts, transformPatch.ts, Node's `stripTypeScriptTypes` anywhere at run time or in tests). tsc's `transpileModule` in the language server is the only compiler. Package R runs after J3; J3 leaves this alone. This settles the hand-offs about the 13 differing patches and Node 26.
- Owner principle, above every other layering note: this codebase has ONE solution for each thing. `@shoreline/lang` (src/lang) is the single home of every language task: parsing and recovery, tokens and literals, walking and node queries, scopes and names, text edits on patches, quoting and literal printing, spans and positions, what code reads and changes, track, bus, control and chain-call recognition, validation, lowering. src/lsp keeps protocol, tsc and type-based answers; src/main keeps runs; src/renderer and src/shared keep UI and data; all of them call src/lang instead of working language questions out themselves. Plan notes that move language helpers to src/shared/dsl mean src/lang instead.
- Owner decision: call chains of thousands of calls and deeply nested `<T>(` casts are not problems. Do not report or fix such extreme sizes, and do not keep code or tests that exist only to support them, unless without it the editor or app crashes.

## Owner decisions after wave 4

- Changing sample rate or buffer size does not cancel a waiting run; the device is still there, so the patch starts once compiled. Losing the device still cancels it.
- No test may depend on the machine's speed or load. Wall-clock timing tests leave the unit suite; where speed matters, a test counts work done instead.
- D14 confirmed: the mixer never edits the `$` suffix, and track rewrites never change it. The design row that said otherwise is corrected.
- D19/tech32: the docs example limits live in the app only. The language server has no notion of docs examples; its copy of the limits goes.
- Every user action outside raw text entry that the app controls goes through the keybindings and command system, including Control Panel undo and redo.
- process41: keep the last good declarations when rebuilding them fails, and show the warning in the status pill. The app should tolerate such failures.
- `:=` is allowed only inside a larger expression: never as a whole statement and never as the whole value of a track. `seq: Pattern := v` at the start of a statement is an error that suggests `const seq: Pattern = v`.
- Type definitions are tight and complete, allowing only what is valid (`pipe(fn, ['200hz', ...])` must type-check).
- A run waits at most 30 s and tsc gets 10 s per compile: confirmed.
- The decorator and `accessor` error messages are confirmed.
- Two systems colliding into an invalid state that is not shown to the user as invalid is a bug (mixer adding a second `.track()` to `x['track'](...)`).
- D6 replaced: a track's name gets a declared type whenever it is easy to be sure of: a chain that starts with a `$` module (`$bus` gives BusTap, `$group` GroupTap, any other TrackTap), with a `const` holding one, or with a call of a function that has a written return type. Every other track keeps its type from its value. Loops can then form only among inferred tracks; there TypeScript's own circularity error is shown in Shoreline words, suggesting a written return type. The loop graph and its rounds go.
- Where speed matters, tests count work (reads of the patch, checker requests), never time.
- Spreading a taken name after SL2001 shows no extra error, as plain TypeScript shows none on the uses.
- Several wrong sends in one option all show at once, if the change is small.
- `:=` names show their real type, never `let freq: any`, in completion and hover.
