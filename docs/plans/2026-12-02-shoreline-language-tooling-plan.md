# Shoreline language tooling: implementation plan

Goal: make the branch match the design and fix every verified review finding.

- Design: `docs/plans/2026-12-02-shoreline-language-tooling-design.md` ("the design"). Its OWNER DECISIONS and section 7.2 win over the rest of it.
- Evidence: findings `F1`–`F172` are in `verified.json`, design gaps (`process0`, `lang5`, …) are in `audit.json`. Read the full entry, including its evidence, before fixing it.
- Section 1 says what we decided, section 2 who does what and when, section 3 the types packages share, section 4 when a wave is done. The appendices give every finding and gap one owner.
- Where a finding's suggested fix disagrees with section 1 or 3, sections 1 and 3 win.

## 1. Decisions

"Tested" means a throwaway test ran it on the real code or the real tsc 7.1.0-beta.

| #   | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Why                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| D1  | The design's section 7.2 changes all apply.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Owner decision.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| D2  | Top-level `return` is one error at the `return`. The parser accepts it (`allowReturnOutsideFunction: true`), the validator reports it, and tsc's TS1108 copy is dropped.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Owner decision. If the parser rejects it, the whole file goes through recovery. F46 closes as intended.                                                                                                                                                                                                                                                                                                                                                                                                                  |
| D3  | enum, const enum, namespace, `import x = N.y` and parameter properties are allowed: `erasableSyntaxOnly: false` in the checker and in `transpileModule`. Top-level `import … from`, `import x = require()`, `export` and `await` are one validator error each. `export` inside a namespace is fine.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Owner decision. Tested: the parser reads every listed form. tsc emits a plain script for a patch with `import z = N.q`, with no `export {}` added.                                                                                                                                                                                                                                                                                                                                                                       |
| D4  | Parentheses: the parser override of `parseParenAndDistinguishExpression` records the outermost range as `node.extra.parenStart` / `parenEnd` when the result starts after the `(`. No `ParenthesizedExpression` nodes. `outerRange(node)` gives the range to edit. Never set `extra.parenthesized`: Prettier and acorn-typescript both read it. `extra` can exist without paren fields, so check for `parenStart`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Tested on 43 tricky forms and 456 source files: 1,058 ranges, all correct, and trees otherwise the same. Arrows, async arrows, return types and `:=` in parentheses all parse as before. Fixes F4 and F25.                                                                                                                                                                                                                                                                                                               |
| D5  | `noImplicitAny: true`, and only the implicit-any codes in an explicit list are hidden.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Differs from the design. Tested: tsc only tracks the type of `let x;` when it is true.                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| D6  | A track's name gets a declared type wherever it is easy to be sure of, read from the members its chain calls and never from what they are given: a chain that starts with a `$` module, with another track's name, with a `const` (or `:=` name) holding one or with a written type, or with a call of a typed function, which a root-level name or a dotted name through root-level namespaces, objects whose every member is a typed function, and `const` aliases reads. A typed function has a written return type and no type parameters. `$bus()` and `$group()` are the only modules whose chains are `BusRooted` / `GroupRooted`; their chains fold each call and member read into `__SlReturn` / `__SlMember` from `__SlBus` / `__SlGroup`, so `.range()` leaves the bus and `.track()` keeps it, and a chain that calls a method giving what a function it is given gives (`pipe`, `map`, `flatMap`, `reduce`, `reduceRight`) keeps its value's type. Any other module, and any track's name, gives `TrackTap` whatever the chain calls; a typed function gives `__SlReturn<typeof f>` folded the same way. Every other track keeps `__SlTap<typeof __sl_tN>`, so loops form only among such inferred tracks: tsc's TS7022 on the track's value shows on its label as "The type of track 'a' depends on itself", suggesting a function with a return type or a `const` with a type, and the TS2502 / TS2577 on its generated declaration are left out. Calls of tracks in a comma list are written with `void` (the last in parentheses), since tsc reads the callee's type there to tell whether the code after runs. The `$group` suffix is its own statement (`void sc;`, name mapped) on the same line before the track. | Owner decision (D6 replaced), with the bus and group chains folded so that a `.range()` off a bus is no send target. Tested: tracks from modules (with `.delay`), track names, consts, typed consts, `:=` names and typed functions (also through namespaces, objects and aliases) read each other with no errors and `a.nope()` still reported; a generic function's track keeps its value's type; two untyped function tracks reading each other give the message on both labels, and a written return type clears it. |
| D7  | The LSP is one ESM file, `.vite/build/shoreline-lsp.mjs`, using `prettier/standalone`. `vite.lsp.config.mts` sets `build.lib` itself, which is what makes Forge drop its CJS default. A banner defines `require` for bundled CommonJS code.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Tested with Forge's real `getConfig`: one file, no extra chunks, and it answers `initialize` from inside an `app.asar` run by Electron 45.4.1 as Node. A real `utilityProcess` with fuses on is only proven by J1's packaged test.                                                                                                                                                                                                                                                                                       |
| D8  | One fallback compiler stays in Main for when the server is down: `stripTypeScriptTypes` with `mode: 'transform'` and `sourceMap: true`, and the inline map cut off the end. It returns the same `CompiledPatch` as the server, and the same tests run on both. It moves lines and drops blank lines, so nothing may assume kept positions.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | A live set must still run patches. Tested in Node 24.12 and Electron's Node 24.22: enum, namespace, `import x = N.y`, parameter properties, `<any>x` and `using` work, and every call position mapped to the exact column. Closes F44. Main parses only on this path.                                                                                                                                                                                                                                                    |
| D9  | `LineIndex` (LSP lines) breaks only at `\n`, `\r\n`, `\r`. `V8LineIndex` uses `computeLineStarts`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | U+2028 differs between them (F95). Differs from the design's wording.                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| D10 | Version checks: the server answers old-text requests with ContentModified; the client drops rename and code action edits when the model has moved on.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Differs from the design: vscode-languageclient throws away the versions on edits.                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| D11 | The tsc package ships with its `lib.*.d.ts` files. Lookup order: `--tsc <path>`, then `resources/app.asar.unpacked`, then upward from the bundle's own folder. Never the current folder.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Differs from the design: the binary crashes without its lib files, and `getExePath` is not exported. Also fixes F116.                                                                                                                                                                                                                                                                                                                                                                                                    |
| D12 | Broken patches recover one top-level statement at a time. Parse each with the strict parser from its offset. On failure, the statement ends at the next line that starts in column 0 with a name and parses strictly. Only the broken statement is loosely parsed, for panels. Its text stays in the lowered code so completion works there, followed by generated closers for whatever it left open. Only SL1000 is shown inside it; tsc errors there are dropped.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Tested on 13 broken patches: good statements keep types, `:=` and labels every time. 300 lines recover in about 13 ms at worst.                                                                                                                                                                                                                                                                                                                                                                                          |
| D13 | Panel edits that change structure ask the LSP to format that statement, apply it only if the model version still matches, and land in the same undo step. The undo step closes when the answer arrives, after 300 ms, or at the next edit, whichever is first. If the server is down, the raw edit stays. Literal drags never format.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Removes Prettier from the renderer without losing edits.                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| D14 | The mixer does not edit `$suffix`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Owner: the mixer never controls the `$` suffix, and track rewrites never change it.                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| D15 | MIDI devices, assets, formatting settings and run records go Main → LSP over `parentPort`. Run records carry the model URI and version sent with the run request. The renderer's only custom LSP request is `shoreline/formatStatement`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Design section 1.2 and 7.2 #1.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| D16 | Check mode wraps a `:=` value with no written type as `(x = __sl_bind(value))`. The prelude declares two overloads: `<T extends string \| number \| boolean \| bigint \| symbol \| null \| undefined \| object>(value: T): T` and `<T>(value: T): T`. Runtime mode does not wrap. The second overload must stay: `unknown` and generic values need it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Fixes F57. Tested: text values keep their literal type, arrays stay changeable, patterns, functions, `void`, `unknown` and generics give no false errors, real errors inside the value still show, and types reach closures. `<const T>` is wrong: it makes arrays read-only.                                                                                                                                                                                                                                            |
| D17 | In check mode, `export {};` and the `declare const` lines go after the patch text, and generated `let x;` ends with a space, not a newline.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Keeps `// @ts-nocheck` first and `@ts-ignore` next to its line (F157, F158). Tested with tsc.                                                                                                                                                                                                                                                                                                                                                                                                                            |
| D18 | A track whose value is not a signal gets no new editor error. A tsc error that lands in generated track code moves to the label and is rewritten.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Design 3.3.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| D19 | Docs examples answer hover and definition only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Design 2.1.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| D20 | The design document is not edited. The "differs from the design" rows above are the record.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | It is the owner's document.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

## 2. Work packages

### Rules for sharing one checkout

1. A file has one owner per wave. Anything not listed is read-only. A needed change elsewhere goes to the coordinator, who passes it to the owner.
2. Only the coordinator edits `package.json`, `pnpm-lock.yaml`, `tsconfig.json`, `knip.json` and `vitest.config.mts`, and only the coordinator runs git.
3. Agents run only their own test files. While others edit, a type error outside your files is not yours. The coordinator runs the full gate after the wave.
4. No native builds, no `pnpm start` and no e2e runs during a parallel wave. J1 does those alone.
5. The package that fixes a bug writes its test. Wave 4 does not backfill.
6. Section 3 types are frozen after wave 1. A change needs the coordinator.

### Wave 0 — blockers (one agent)

**W0.** Lockfile (F1), ESM bundle (F3, D7), hover freeze (F2), `erasableSyntaxOnly: false` (D3).
Files: `pnpm-lock.yaml`, `vite.lsp.config.mts`, `forge.config.ts`, `supervisor.ts`, `docRewriter.ts`, `lspHelpers.ts`, `sessionDir.ts`, `tscBridge.ts`, `framedJsonRpc.ts`, `shorelineLspCore.test.ts`, new `builtServer.test.ts`.
_Done when_ the built file answers initialize, hover on every schema name plus `Signal`, and diagnostics; and the frozen install passes.

### Wave 1 — shared ground (one agent, in this order)

Everything later depends on this. It changes structure, not behaviour, except in S2.

**S1. Types and file splits.** Add every type in section 3, with working or throwing stubs, and update callers so `pnpm typecheck` passes.

- `src/lsp/serverHandlers.ts` → `diagnostics.ts`, `codeActions.ts`, `inlayHints.ts`, `formatting.ts`. Formatting code moves out of `lspHelpers.ts` into `formatting.ts`. Delete `serverHandlers.ts`.
- `src/renderer/dsl/requote.ts` and its test → `src/lang/requote.ts`.
- `DOCS_EXAMPLE_ROOT`, `DocsTarget` and command names → `src/shared/languageTooling.ts`.
- `src/lsp/__tests__/shorelineLspActions.test.ts` and `shorelineLspCore.test.ts` → one test file per feature, named after its source file.
- `server.ts` registers every handler, including stubs for typeDefinition, foldingRange, selectionRange and `shoreline/formatStatement`.
- `src/lang/index.ts` exports everything in 3.1 and 3.2, so nobody edits it in wave 2.
- `usePatchRunner.ts` stops pushing run records. Run-based hints are off until H sends them from Main.
- The run request passes the URI and version through `usePatchRunner.ts`, `preload.ts`, `ipcTypes.ts` and `app.ts`.
- `buildDeclarations(schemas)` wraps `buildLibSource` + `buildDocsIndex`, and the app, `scripts/generateLib.ts` and both test harnesses call it.

**S2. Small shared code.** `outerRange` and the parser override (D4); both line indexes (D9, F95); and one scope module, `src/lang/scope.ts`, replacing `scopeQueries.ts` (F82, F106). Scopes cover functions, blocks, loops, switch, catch, classes, static blocks, namespaces, enums, parameter properties, tracks and `:=` names.
_Done when_ the full unit suite passes and the paren table and the scope table (one test per scope kind, with shadowing) pass.

### Wave 2 — foundations (parallel)

**A1. Parser.** D2 (parser half), D12; keyword labels (`type`, `namespace`, `declare`, `module`, `interface`, `abstract`), ternary / `case` / optional-type `:=` forms, redeclared names and other non-syntax errors left to tsc, SL1000 range, label rules, `cache: false`.
Files: `src/lang/{ast,acornPlugin,parser,looseRecovery,trackLabels}.ts`, tests `parserAndValidator`, new `tsSyntax`, `recovery`.
_Accept:_ the D12 table; every valid label prefix × suffix; every TypeScript form in `tests4` parses without recovery; a `const x` twice still parses strictly.

**A2. Validator and lowering.** D2 and D3 (validator half), D6, D16, D17; `:=` in parenthesised arrows, comma values, optional chains, `||=`, namespace blocks; writes to and early reads of `:=` names; track / `:=` name clashes; leftover `name: value` arguments; end-of-value positions (F9).
Subtasks, in order: (1) hoisting and validator, (2) emitter, D16, D17, (3) cycle graph D6, (4) snapshots, executed tests, SpanMap fuzz.
Files: `src/lang/{validator,hoistAnalysis,lower,spanEmitter,sourceMap}.ts`, new `trackCycles.ts`, tests `lowerAndSpanMap`, new `loweringRuns`, `spanMapProperties`, `trackCycles`.
_Accept:_ exact snapshots of both modes per construct; each lowered shape runs in `node:vm` with the right value; the six cycle patches in F6 and lang5, plus cycles through a const, a function and a `:=` name, give zero errors, and `a.nope()` in each still errors; every identifier round-trips through the map on all docs examples and 1,000 seeded random patches.

**A3. Run table.** `buildRunTable`, on the original tree: argument spans, call spans, interpolations, control placement, control errors. The panel and the run use the same control scan.
Files: new `src/lang/runTable/**`, `src/lang/{astLiterals,callSiteLiterals}.ts`, `src/shared/dsl/controlCalls.ts` and its tests. Copies the logic from `src/main/dsl/{argumentSpanAnalyzer,callSiteSpanAnalyzer,templateInterpolation,patternChains,controlCallValidation,controlPlacement}.ts`, which stay until H deletes them.
_Accept:_ every `argumentSpanAnalyzer.test.ts` case in Stage 0 offsets; every `:=` form gives the same spans as its `const` form; the table survives `structuredClone`; scope cases in F155.

**B. Formatter.** Full acorn → Prettier tree conversion, re-parse safety check, all options passed through, canonical prefix order, comments, final newline, minimal edits, one quote rule, `formatStatement`.
Files: `src/lang/{prettierPlugin,prettierQuotes,prettierWetChain,requote}.ts`, `src/lsp/formatting.ts`, `src/shared/dsl/prettierOptions.ts`, `src/renderer/components/FormatterSettingsTab.tsx`, tests `prettierPlugin`, `requote`, `formatting`, `FormatterSettingsTab`, and `components/monaco/__tests__/{quoteStyle,shorelinePrettier,wetChain}`.
_Accept:_ all docs and guide examples × quote styles × widths 40 and 120 are stable and keep the same tree and each comment once; the `tests4` TypeScript table round-trips; a tree that changes returns the text unchanged.

**C1. Server sessions and documents.** Subtasks: (1) one session per port, shutdown, cancel, version checks in one wrapper (it lives in `server.ts`; handlers do not repeat it); (2) document store: cached line tables, edit log, docs limit; (3) stdio test harness.
Files: `src/lsp/{server,entry,protocol,documentStore,lspHelpers}.ts`, `src/lsp/__tests__/{lspTestHarness,stdioHarness,server,documentStore,builtServer}.*`, `src/main/languageService/__tests__/languageServerHarness.ts`.
_Accept:_ shutdown then reconnect answers hover and compile; late replies never reach a new port; U+2028, CRLF, emoji and multi-change edits stay in step; five patches plus 200 docs examples keep at most 16 docs open; with tsc missing, syntax errors and formatting still work.

**C3. tsc process and checker access.** Subtasks: (1) state machine with Retry, handshake limit, overlay record, session folder; (2) `withChecker` (the older bridge calls stay until J3, because wave 3 files still use them).
Files: `src/lsp/{tscBridge,framedJsonRpc,sessionDir}.ts`, new `checker.ts`, `src/lsp/__tests__/{tscBridge,checker}.*`.
_Accept:_ killing tsc mid-request gives ContentModified and recovers without a fixed sleep; five kills pause and Retry resumes; a missing tsc fails requests at once; a check right after an edit sees the new text; cancel and timeout both stop the work.

**D1. Main, supervisor, packaging.** Status and Retry, liveness ping, pid reaping, session folder cleanup, D15 pushes with replay on restart, MIDI and asset watching, declarations fallback, packaging that throws when tsc is missing, deep codesign check.
Files: `src/main/languageService/supervisor.ts` and new `__tests__/supervisor.test.ts`, `src/main/app.ts` (not the `DSL_EXECUTE` handler), `src/preload/preload.ts`, `src/shared/ipcTypes.ts`, new `src/main/midiDevicePoll.ts`, `forge.config.ts`, `vite.*.config.mts`, `.github/workflows/*`.
_Accept:_ a fake `utilityProcess` drives restart, pause, Retry, replay, double-connect and pending compiles; a compile with no ready server returns at once, not after 3 s.

**D2. Client shell.** Subtasks: (1) `portTransport.ts` and one `createClient`; (2) status pill with Retry, rename refusal shown, D10, 120 ms diagnostics delay; (3) docs models that send nothing until hover, peek text, restored comments, `unusualLineTerminators: 'auto'`; (4) the keybindings JSON schema.
Files: `src/renderer/components/monaco/languageServer/**`, new `components/LanguageStatusPill.tsx`, `components/patchEditor/{useMonacoRegistrations,useEditorMouseGestures,editorOptions}.ts`, `components/monaco/{exampleModels,patchLanguage,docsExampleFiles,monacoLanguage,jsonBuffers,keybindingsCompletion,keybindingsDiagnostics}.ts` and tests, `components/ExampleEditor.tsx`, `components/MonacoPatchEditor.tsx`, `src/renderer/App.tsx` (pill only).
_Accept:_ a fake port closes and reopens in under 500 ms with each provider registered once and documents reopened; mounting 200 examples sends zero messages; an edit answered for an old version is dropped.

**E3. Docs index.** The generator records `{name, span, page}` as it prints each declaration; `docsIndex.ts` only looks names up.
Files: `src/main/dsl/{typescriptLibGen,videoLibGen}.ts`, `src/shared/dsl/{docsIndex,tsDeclaration}.ts`, `scripts/generateLib.ts`, new `src/shared/dsl/__tests__/docsIndex.test.ts`, `src/main/dsl/__tests__/{libTypes,chainTypes,videoLibGen}.test.ts`.
_Accept:_ every declared name, member, parameter, output and `{@link}` has an entry or is on a skip list, every entry names a real page, and the two lib tests no longer use TypeScript 5.9.

### Wave 3 — features (parallel)

**C2. Diagnostics.** Merge, tags, related information, rewritten bus / send / track errors (D18), exact implicit-any list, errors never reported as empty.
Files: `src/lsp/{diagnostics,trackSemantics}.ts` and tests.
_Accept:_ each Shoreline error has one exact code, range and message, the full list matches, and nothing contains `__sl_`.

**E1. Completion.** Assets (builtins, voices, kinds, quoting), MIDI, `$group`, empty patch, no auto-imports.
Files: `src/lsp/completions.ts`, new `assetCompletions.ts`, tests.
_Accept:_ the deleted `workspacePathCompletion.test.ts` and `midiCompletionProvider.test.ts` cases, ported; every trigger character tsc advertises is safe.

**E2. Navigation and rename.** `:=` hover, internal names hidden, one `sameUri`, symbol ranges, typeDefinition / folding / selection, rename checks with re-parse, parser-based requote in hovers.
Files: `src/lsp/{navigation,rename,docRewriter}.ts`, new `uri.ts`, tests.
_Accept:_ exact target spans from prefix, name, suffix and use; Windows and special-character URIs; every refused rename states why; every schema name hovers as `name`, `name()` and `name(1)`.

**F1. Control and quick fixes** (largest port, about 3,000 deleted lines). Subtasks, in order: (1) call and signature lookup through `getResolvedSignature` and schemas, (2) add, Add all, units, unique labels, (3) unwrap, swap, note and Hz text, (4) spelling and quote fixes.
Files: `src/lsp/{quickFixes}.ts`, new `src/lsp/controlFixes/**`, tests.
_Accept:_ the six deleted base test tables, ported. Each test applies the edit, expects exact text, zero new diagnostics and that the patch runs.

**F2. Extract.** Exact node choice, innermost valid scope, captures, refusal when meaning could change, `:=` rules, small edits. Subtasks: (1) scope and capture rules, (2) extract constant and function, (3) `codeActions.ts` dispatch, `context.only` and automatic triggers.
Files: `src/lsp/{refactors,codeActions}.ts`, new `extractScope.ts`, `captures.ts`, tests.
_Accept:_ a table per finding; each test expects exact text, zero new diagnostics and the rename command on the new name; refused cases offer nothing.

**F3. Inline variable.** Find the variable by the checker's symbol, add parentheses and semicolons where needed, refuse when meaning could change. Uses S2's scopes, not F2's files.
Files: `src/lsp/inlineVariable.ts`, tests.
_Accept:_ a table per finding with exact text and zero new diagnostics; refused cases offer nothing.

**G. Inline hints.** Port signal sites and channel folding (about 1,050 lines), lookups by type name in one batch, run records as fallback moved through edits.
Files: `src/lsp/inlayHints.ts`, new `src/lsp/signalSites/**`, `src/shared/dsl/{signalSites,outputResolutionRule,channels}.ts`, `src/main/dsl/signalSiteTables.ts`, tests.
_Accept:_ ported `signalSites.test.ts` and `outputResolutionHints.test.ts`; hints show before a run; a 300-line patch stays under a fixed call count; records for an old version move or drop.

**H. Runtime.** Subtasks: (1) `localCompiler.ts` (D8) and `runtimeCompiler.ts`; (2) executor reads `CompiledPatch` and `RunTable`, deletes the old analyzers; (3) exact error positions, strict function wrapper; (4) `DSL_EXECUTE`: run counter, stop and queue order, run records to the supervisor.
Files: `src/lsp/runtimeCompiler.ts`, `src/main/dsl/**` except `typescriptLibGen.ts`, `videoLibGen.ts`, `signalSiteTables.ts` and E3's tests, `src/main/app.ts` (`DSL_EXECUTE`, stop and param handlers only), `src/renderer/app/hooks/usePatchRunner.ts`, new `src/main/dsl/__tests__/compiledRuns.test.ts`.
_Accept:_ every executor, span, position and error suite runs on both compilers with equal results, and all docs examples run on both; a test counts parses in Main: 0 with the server, 1 without; stop, newer run and workspace change during a compile all cancel it.

**I1. Source edits.** `outerRange`, safe on recovered trees, `?.` chains, shared helpers, no Prettier in the renderer bundle.
Files: `src/renderer/dsl/**`, `src/renderer/eq/{eqSourceEdit,eqSourceLocate,eqLaneEdit}.ts`, `src/renderer/inlinePanel/sourceEdit.ts`, `src/renderer/keyframes/keyframesSourceEdit.ts`, `src/renderer/mixer/mixerTrackState.ts`, `src/renderer/hooks/useQuoteExample.ts`, and their tests.
_Accept:_ set and remove each option on bare, parenthesised, ternary, `:=` and `?.` receivers, and on typed patches with one syntax error; the result always parses or the edit is refused.

**I2. Gestures.** Tracked literals for drags, one gesture helper for undo stops, discovery about 50 ms after typing, D13.
Files: `src/renderer/app/{sliderChange,buttonChange,controlAnchors,controlBinding}.ts` and tests, `src/renderer/app/hooks/useControls.ts`, new `src/renderer/app/editGesture.ts`, `src/renderer/components/{ControlPanel.tsx,VuKnob.tsx,VuMeter.tsx,VuMeterPanel.tsx,VuSendDials.tsx,controlPanel/**}`, `src/renderer/components/patchEditor/codeFormat.ts`, and all of `inlinePanel/`, `eq/`, `keyframes/`, `mixer/` not owned by I1.
_Accept:_ a real text model runs 60-step drags for slider, EQ, keyframes, mixer fader, pan and send: only the literal changes, one undo restores it, no parse per frame, a structural edit formats inside the same undo step, and typing during the wait keeps the raw edit.

### Wave 4 — proof (one after another)

**J1.** e2e specs and the packaged test (fuses, unpacked tsc, real `utilityProcess`, one squiggle, one completion, one run). Files: `e2e/**`, `playwright.config.ts`, `.github/workflows/release.yml`, new `scripts/test-packaged.mjs`.
**J2.** Docs and guide type-check suite with the 5 failing examples fixed, the naming rule and `:=` docs, changelog (top-level `return` is Breaking with a before/after), TESTING.md, and a check that every deleted base test is ported or has a reason. Files: `src/shared/dsl/{globalDocs,typeDocs}.ts`, `src/renderer/docs/**`, `crates/**` docs only, `.changes/**`, `TESTING.md`, `src/main/languageService/__tests__/{guideExamples,docsExamples}.test.ts`.
**J3.** Clean up: remove the index signature from `BaseNode` and narrow the node types (F96; it touches most files, so it comes last), delete dead code, fix stale comments, knip.
**K.** Adversarial review of the whole diff against the design by someone who wrote none of it, then fixes for what it confirms.

## 3. Interfaces

S1 writes these exactly. Offsets are Stage 0 UTF-16 unless the name says otherwise. Everything that crosses a process is plain data.

### 3.1 Language core (`@shoreline/lang`)

```ts
interface SourceSpan {
    start: number;
    end: number;
} // end is exclusive

// ast.ts
interface ParenExtra {
    parenStart?: number;
    parenEnd?: number;
} // on BaseNode.extra
function outerRange(node: ShorelineNode): SourceSpan;
class LineIndex {
    // \n, \r\n, \r only
    positionAt(offset: number): { line: number; character: number };
    offsetAt(line: number, character: number): number; // clamps before the line break
}
class V8LineIndex extends LineIndex {} // computeLineStarts

// parser.ts
interface BrokenStatement extends SourceSpan {
    diagnostic: ShorelineDiagnostic;
}
interface ParseResult {
    source: string;
    program: Program;
    comments: Comment[];
    diagnostics: ShorelineDiagnostic[];
    broken: readonly BrokenStatement[]; // in order; empty when strict
    readonly recovered: boolean; // broken.length > 0
}
// Nodes from a broken statement carry `loose: true` on the statement node.
function parseShoreline(
    source: string,
    options?: { recover?: boolean; cache?: boolean },
): ParseResult;

// scope.ts
type BindingKind =
    | 'const'
    | 'let'
    | 'var'
    | 'param'
    | 'function'
    | 'class'
    | 'enum'
    | 'namespace'
    | 'import'
    | 'catch'
    | 'track'
    | 'inline';
interface Binding {
    name: string;
    kind: BindingKind;
    node: ShorelineNode; // the declaring name
    init: Expression | null; // the value, when it never changes
    scope: Scope;
}
interface Scope {
    node: ShorelineNode;
    parent: Scope | null;
    bindings: ReadonlyMap<string, Binding>;
}
interface ScopeIndex {
    root: Scope;
    scopeAt(node: ShorelineNode): Scope;
    resolve(identifier: Identifier): Binding | null; // null: a global
    references(binding: Binding): readonly Identifier[];
    parentOf(node: ShorelineNode): ShorelineNode | null;
}
function buildScopes(program: Program): ScopeIndex; // cached per program

// lower.ts — LoweredResult keeps its fields and adds:
interface TrackCallSpan {
    /* today's fields */ label: TrackLabel;
} // no second label parse
function lowerShoreline(
    parsed: ParseResult,
    mode: LowerMode,
    validation?: ValidationResult,
): LoweredResult;
const SL_BIND_FN = '__sl_bind';
```

### 3.2 Run table and compiled patch

V8 names a call by one position. `anchor` is that position on Stage 0 (measured in Node 24): the property name for `a.b()` and `a?.b()`, the callee for `f()`, the template for a tagged template, the keyword for `new`. Calls of any other shape are not in the table.

```ts
interface RunTableCall extends SourceSpan {
    anchor: number;
    startLine: number; endLine: number;                      // 1-based
    kind: 'module' | 'pattern' | 'other';
    args: Record<string, SourceSpan>;
}
interface RunTable {
    calls: RunTableCall[];                                   // sorted by anchor, anchors unique
    interpolations: { span: SourceSpan; parts: ResolvedInterpolation[] }[];
    controls: { anchor: number; group: string[] }[];
    controlErrors: ShorelineDiagnostic[];
}
function buildRunTable(parsed: ParseResult, schemas: readonly ModuleSchema[]): RunTable;

interface CompiledPatch {
    source: string;
    jsCode: string;                                          // no source map comment
    sourceMapText: string;                                   // always present
    loweredCode: string;
    segments: readonly SpanMapSegment[];
    trackCallSpans: readonly TrackCallSpan[];
    runTable: RunTable;
}
type CompileResult =
    | { status: 'ok'; compiled: CompiledPatch }
    | { status: 'refused'; diagnostics: ShorelineDiagnostic[] }   // show these; do not fall back
    | { status: 'unavailable'; reason: string };                  // use compileLocally

// src/main/dsl/localCompiler.ts
function compileLocally(source: string, schemas: readonly ModuleSchema[]): CompileResult;
// supervisor.ts
compileForRuntime(req: { uri?: string; version?: number; source: string }): Promise<CompileResult>;
// executor.ts: options.compiled?: CompiledPatch. Absent means compileLocally.
```

Both compilers refuse the same patches: validator errors, control errors and emit errors are `refused`.

### 3.3 Server

```ts
interface RequestContext { signal: AbortSignal; services: ServerServices }
interface ServerServices {
    docs: DocumentStore; checker: CheckerAccess; bridge: TscBridge;
    paths: SessionDirPaths; docRewriter: DocRewriter;
    getSettings(): ShorelineLspSettings; getSchemas(): readonly ModuleSchema[];
    getMidi(): MidiDeviceNames; getAssets(): readonly WorkspaceAssetEntry[];
    getRunRecords(uri: string): RunRecords | null;
}
// Every handler: (ctx: RequestContext, params) => Promise<result>.
// computeQuickFixes(ctx, doc, params) and computeRefactors(ctx, doc, params) return CodeAction[].

interface CheckerContext {
    api: API; program: Program; checker: Checker; sourceFile: SourceFile;
    toVirtual(offset: number, feature: SpanMapFeature): number | null;
    toOriginal(virtual: SourceSpan): { span: SourceSpan; exact: boolean } | null;
}
interface CheckerAccess {
    // Fresh snapshot, one batch, timeout, cancel and dispose are handled here.
    withChecker<T>(doc: OpenDocumentState, opts: { signal: AbortSignal; timeoutMs: number },
        fn: (c: CheckerContext) => Promise<T>): Promise<T>;
}
// withChecker throws ResponseError: ContentModified (-32801), RequestCancelled (-32800), or
// ServerCancelled (-32802) when tsc is not ready or times out. It never returns a fallback.
const HINT_TIMEOUT_MS = 1500, REFACTOR_TIMEOUT_MS = 3000;

// documentStore.ts: OpenDocumentState adds
//   virtualLines: LineIndex; validation: ValidationResult; scopes: ScopeIndex;
mapOffsetSince(uri: string, version: number, offset: number): number | null;  // null: edited or too old

// formatting.ts
formatShorelineText(text: string, settings: ShorelineLspSettings): Promise<string>;
formatChangedStatements(text: string, spans: readonly SourceSpan[], settings): Promise<string>;
minimalTextEdits(lines: LineIndex, oldText: string, newText: string): TextEdit[];
// LSP request 'shoreline/formatStatement':
//   { textDocument: { uri, version }, position } -> { version, edits: TextEdit[] } | null
// renderer, languageServer/formatStatement.ts:
requestStatementFormat(model: ITextModel, offset: number): Promise<ISingleEditOperation[] | null>;

// test harness
applyCodeAction(client, uri, action): Promise<{ text: string; diagnostics: Diagnostic[] }>;
```

### 3.4 Main, server and renderer messages

```ts
interface MidiDeviceNames {
    inputs: string[];
    outputs: string[];
}
interface RunRecords {
    uri: string;
    version: number;
    outputs: { callAnchor: number; slot: string; output: string }[];
    mono: { callAnchor: number; module: string; channels: Channels }[];
}
type MainToLspMessage =
    /* kept: portHandoff, shutdown, declarationsUpdated, assetsChanged */
    | { type: 'midiDevicesChanged'; devices: MidiDeviceNames }
    | { type: 'settingsUpdated'; settings: ShorelineLspSettings } // replaces, never merges
    | { type: 'runResultsUpdated'; records: RunRecords }
    | {
          type: 'compileForRuntime';
          requestId: string;
          uri?: string;
          version?: number;
          source: string;
      }
    | { type: 'ping'; id: number }
    | { type: 'retryTypeChecker' };
type TypeCheckerState =
    'starting' | 'ready' | 'restarting' | 'paused' | 'missing';
type LspToMainMessage =
    | { type: 'ready'; sessionDir: string }
    | { type: 'pong'; id: number }
    | {
          type: 'typeChecker';
          state: TypeCheckerState;
          pid: number | null;
          message?: string;
      }
    | {
          type: 'compileForRuntimeResult';
          requestId: string;
          result: CompileResult;
      };

interface LanguageStatus {
    server: 'starting' | 'ready' | 'restarting' | 'failed';
    typeChecker: TypeCheckerState;
    message?: string;
}
// IPC: LANGUAGE_STATUS (Main -> renderer), LANGUAGE_RETRY (renderer -> Main)
// DSL_EXECUTE takes one object and can answer 'cancelled':
interface DslExecuteRequest {
    source: string;
    sourceId?: string;
    trigger?: QueuedTrigger;
    uri?: string;
    version?: number; // the Monaco model's
}
// DSLExecuteResult adds: cancelled?: true

function buildDeclarations(schemas: readonly ModuleSchema[]): {
    libSource: string;
    docsIndex: DocsIndex;
};
```

The supervisor keeps the last declarations, MIDI, assets, settings and run records, and sends them again on `ready`. The server drops run records whose version is newer than the open text or cannot be followed through the edit log.

## 4. Acceptance gate for each wave

1. `pnpm typecheck`, `pnpm lint`, `pnpm exec knip` and unit tests pass, with the two known unreliable tests stable over 10 runs.
2. Each finding in the wave has a test that failed on a2021a40 and passes, or a note saying why a test is impossible.
3. An independent verifier re-runs the original repro for every critical, high and medium finding.
4. No edits outside the owner's files without a recorded hand-off. No skipped or weakened tests.
5. Comments follow AGENTS.md (present tense, no history).
6. The built server test passes, so the bundle never breaks unnoticed.
7. Language core changes re-run the D4, D6, D12 and D16 tables.

## 5. Risks

- F1 and G are ports. They reuse the base algorithms and tests rather than inventing new ones.
- A2, F1, F2 and H are the largest packages. If one runs out of room, split it at its numbered subtasks, one agent after another, not in parallel.
- `acorn-typescript` is patched by overriding methods. The D4 table guards an upgrade.
- Some anchors could shift when an emitter drops parentheses around a callee. The table leaves those calls out.
- Windows and signed macOS builds cannot be fully tested here. Unit tests cover URI forms, and the packaged test runs in release CI.
- `stripTypeScriptTypes` transform mode is marked experimental in Node. Tests on both compilers guard it.

## Appendix A: findings

The first package named owns the item and its test. Any others do the part stated.

| #    | Severity | Check     | Package                                             | Finding                                                                                                      |
| ---- | -------- | --------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| F1   | critical | confirmed | W0                                                  | Lockfile mismatch                                                                                            |
| F2   | critical | partly    | W0                                                  | Hover on some modules freezes server                                                                         |
| F3   | critical | confirmed | W0                                                  | Built language server crashes at start                                                                       |
| F4   | high     | confirmed | A2, on S2’s paren ranges                            | Lowering ignores parentheses (`:=` in parenthesised arrow bodies and comma values)                           |
| F5   | high     | confirmed | A1                                                  | Recovery parser mishandles TypeScript and `:=` while a syntax error exists                                   |
| F6   | high     | confirmed | A2                                                  | Track feedback gives false TS2502 errors                                                                     |
| F7   | medium   | confirmed | B                                                   | Formatter deletes enum members                                                                               |
| F8   | medium   | confirmed | B                                                   | Formatter fails on parenthesised types, heritage clauses, import types                                       |
| F9   | high     | confirmed | A2                                                  | Member completions fail at end of track line or `:=` value                                                   |
| F10  | medium   | partly    | E1                                                  | Asset path completion lost builtins, voices, kind filtering, backticks                                       |
| F11  | high     | confirmed | G; H sends the records                              | Run hints go stale or hit wrong buffer                                                                       |
| F12  | high     | confirmed | G                                                   | Type-based output hints never appear                                                                         |
| F13  | medium   | confirmed | G                                                   | Inlay hints make thousands of checker calls                                                                  |
| F14  | high     | confirmed | F3                                                  | Inline variable edits wrong same-named variable                                                              |
| F15  | high     | confirmed | E2                                                  | URIs compared as plain strings (Windows/special paths)                                                       |
| F16  | high     | confirmed | F1                                                  | Control quick fixes (wrap, unwrap, convert) use wrong signatures                                             |
| F17  | high     | confirmed | F1                                                  | Wrong param lookup for method-chain arguments                                                                |
| F18  | high     | confirmed | F1                                                  | Shipped quick fixes removed                                                                                  |
| F19  | medium   | confirmed | F2                                                  | Extract separates `$` from pattern template                                                                  |
| F20  | medium   | confirmed | F2                                                  | Extract pulls method without object                                                                          |
| F21  | medium   | confirmed | C1                                                  | Client shutdown permanently kills shared language server                                                     |
| F22  | high     | confirmed | H                                                   | Recorded argument spans truncated in compiled path                                                           |
| F23  | high     | confirmed | H                                                   | Line-only source mapping gives wrong lines                                                                   |
| F24  | high     | confirmed | G                                                   | Run hints placed at call instead of value                                                                    |
| F25  | high     | confirmed | I1                                                  | Source edits mishandle parenthesised nodes (parens not in AST)                                               |
| F26  | medium   | confirmed | G; H sends the records                              | Mono fold hints, tooltips and click-to-insert gone                                                           |
| F27  | medium   | confirmed | A2                                                  | `name: value` call arguments accepted                                                                        |
| F28  | medium   | confirmed | B                                                   | Formatter deletes method type parameters                                                                     |
| F29  | medium   | confirmed | B                                                   | Formatter deletes other keywords and arguments                                                               |
| F30  | low      | confirmed | B                                                   | Formatter duplicates comments in binding types                                                               |
| F31  | medium   | confirmed | F3                                                  | Inline variable omits parentheses                                                                            |
| F32  | medium   | confirmed | F3                                                  | Inline variable ASI hazard                                                                                   |
| F33  | medium   | confirmed | F3                                                  | Inline variable changes shorthand key                                                                        |
| F34  | medium   | confirmed | F2; F3 does inline                                  | Extract/Inline mishandle `:=` names                                                                          |
| F35  | medium   | partly    | F1                                                  | Control fixes offered where signals cannot go                                                                |
| F36  | medium   | partly    | F2                                                  | Extract moves code out of scope of its variables                                                             |
| F37  | medium   | partly    | F2                                                  | Extract accepts assignment targets and keys                                                                  |
| F38  | low      | confirmed | F2                                                  | Extract function misses captures                                                                             |
| F39  | medium   | confirmed | F2                                                  | Extract offered without checker data                                                                         |
| F40  | medium   | confirmed | E2                                                  | Rename of built-ins allowed                                                                                  |
| F41  | medium   | confirmed | C3                                                  | API session reads stale tsc snapshot after edits                                                             |
| F42  | low      | confirmed | C3                                                  | tsc failing to start hangs requests forever                                                                  |
| F43  | low      | partly    | C3                                                  | transpileModule quadratic time                                                                               |
| F44  | medium   | confirmed | H                                                   | Two compilers accept different patches                                                                       |
| F45  | low      | confirmed | H                                                   | Stop during pending compile lets patch start                                                                 |
| F46  | low      | by-design | A2; J2 writes the changelog entry                   | Top-level return broken                                                                                      |
| F47  | medium   | confirmed | A3 builds the table; H uses it                      | `:=` values lose argument spans and highlighting                                                             |
| F48  | medium   | confirmed | A3; H checks the run                                | `:=`-bound control groups rejected at run though panel accepts                                               |
| F49  | medium   | confirmed | I1, on A1’s recovery                                | Panel edits rewrite TypeScript code on recovered trees                                                       |
| F50  | medium   | confirmed | I1                                                  | Track option edit checks parentheses by text                                                                 |
| F51  | medium   | confirmed | E3                                                  | Go to Definition on outputs returns nothing                                                                  |
| F52  | high     | confirmed | J1                                                  | E2E tests expect removed behaviour                                                                           |
| F53  | low      | confirmed | J2                                                  | Missing changelog entries                                                                                    |
| F54  | medium   | partly    | A2                                                  | Lowering tests do not check executed or exact results                                                        |
| F55  | medium   | confirmed | B                                                   | No test that formatting preserves the program                                                                |
| F56  | medium   | confirmed | A1                                                  | Track labels named after TS contextual keywords rejected                                                     |
| F57  | medium   | confirmed | A2                                                  | `:=` names lose literal type                                                                                 |
| F58  | medium   | confirmed | A2                                                  | `:=` names reassignable / readable early                                                                     |
| F59  | low      | partly    | A2                                                  | Track and `:=` name clash not detected                                                                       |
| F60  | medium   | confirmed | J2 checks none is missing; each port brings its own | Deleted editor tests not replaced                                                                            |
| F61  | medium   | confirmed | E1                                                  | String completion edits produce broken strings                                                               |
| F62  | low      | confirmed | C1                                                  | Line table rebuilt on every mapping call                                                                     |
| F63  | medium   | confirmed | G                                                   | Cancelled/timed-out requests keep running                                                                    |
| F64  | low      | confirmed | E3                                                  | Go to Definition does nothing on undocumented lib names                                                      |
| F65  | medium   | confirmed | F2; B writes the statement formatter                | Code actions reformat the whole patch                                                                        |
| F66  | high     | confirmed | F1                                                  | Control labels not unique / range excludes value                                                             |
| F67  | medium   | confirmed | F2                                                  | Post-extract rename targets wrong variable                                                                   |
| F68  | medium   | confirmed | E2                                                  | Rename decides track by name only                                                                            |
| F69  | low      | partly    | C2                                                  | Failed type checks reported as no problems                                                                   |
| F70  | low      | partly    | F2                                                  | Extract work runs on every caret move                                                                        |
| F71  | medium   | confirmed | C3                                                  | Partial tsc startup failure cached forever                                                                   |
| F72  | low      | confirmed | C3                                                  | tsc restart backoff and limit bypassed by requests                                                           |
| F73  | low      | partly    | C3                                                  | Unhandled rejections when tsc dies during compile                                                            |
| F74  | medium   | confirmed | D1; D2 draws the pill                               | Language server death/pause: no status shown and requests hang                                               |
| F75  | medium   | confirmed | H                                                   | No test runs compiled path                                                                                   |
| F76  | medium   | partly    | D1                                                  | Unresponsive tsc delays every run by 3 s                                                                     |
| F77  | medium   | confirmed | D1                                                  | Nothing tests the supervisor / built server / new process code                                               |
| F78  | low      | partly    | D2                                                  | Cmd+hover and Peek broken on documented names                                                                |
| F79  | medium   | confirmed | D2                                                  | Refused rename is silent                                                                                     |
| F80  | medium   | confirmed | D1                                                  | MIDI device completion stale or missing                                                                      |
| F81  | low      | confirmed | I1                                                  | x?.track() not recognised                                                                                    |
| F82  | medium   | partly    | S2                                                  | Multiple scope resolvers with different rules                                                                |
| F83  | medium   | confirmed | B; C1 replaces settings whole                       | Prettier options beyond a short list ignored                                                                 |
| F84  | medium   | confirmed | A1                                                  | Parser treats redeclared names as syntax errors, adding duplicate/false errors and blocking patches that ran |
| F85  | medium   | confirmed | C2                                                  | Diagnostics lose tags and related information                                                                |
| F86  | medium   | confirmed | H, on A1’s recovery                                 | Run reports a false track label error instead of the real syntax error                                       |
| F87  | low      | confirmed | F3                                                  | Inline variable captures names and changes evaluation                                                        |
| F88  | low      | confirmed | F2                                                  | Extract hoists loop conditions                                                                               |
| F89  | low      | confirmed | F2                                                  | Extract function breaks this/arguments/outer writes                                                          |
| F90  | low      | confirmed | C3                                                  | EPIPE writing to dead tsc crashes server                                                                     |
| F91  | low      | confirmed | A1                                                  | `:=` after `case x:` breaks                                                                                  |
| F92  | low      | confirmed | A1                                                  | `x ? (a) : n => n` does not parse                                                                            |
| F93  | low      | confirmed | A1                                                  | Ternary counter reset in wrong places                                                                        |
| F94  | low      | confirmed | A1                                                  | `f(a?: T := 1)` accepted                                                                                     |
| F95  | medium   | confirmed | S2; D2 sets the editor option                       | U+2028/2029 counted as line breaks                                                                           |
| F96  | low      | partly    | J3                                                  | @shoreline/lang alias with weak AST types                                                                    |
| F97  | low      | confirmed | A3 builds the table; H uses it                      | Run compile duplicates work; callSiteLiterals unused                                                         |
| F98  | low      | confirmed | A2                                                  | `:=` in optional chain leaks scope                                                                           |
| F99  | low      | confirmed | A1                                                  | Unicode-escaped track label loses its track                                                                  |
| F100 | low      | confirmed | A1                                                  | Parenthesised comma expression track value rejected                                                          |
| F101 | low      | confirmed | A1                                                  | Formatting silently fails on semantic parse errors                                                           |
| F102 | low      | confirmed | B                                                   | Two names for formatter options                                                                              |
| F103 | low      | confirmed | B                                                   | Misleading prettierPlugin header comment                                                                     |
| F104 | low      | confirmed | B                                                   | `.wet()` line rule fails for chains ending in property/index                                                 |
| F105 | low      | partly    | A2; H deletes the Main copy                         | Duplicate position-mapping code in sourceMap                                                                 |
| F106 | low      | partly    | S2                                                  | Language rules written several times                                                                         |
| F107 | low      | partly    | C1                                                  | No LSP tests for crash/reconnect/Windows cases                                                               |
| F108 | low      | confirmed | C1                                                  | Docs-example test cannot fail                                                                                |
| F109 | low      | confirmed | C3                                                  | Crash-recovery test fixed wait                                                                               |
| F110 | low      | confirmed | E1                                                  | Track-group completion wrong contexts and candidates                                                         |
| F111 | low      | confirmed | E1                                                  | No completion in empty document                                                                              |
| F112 | low      | confirmed | E2 uses the requoter B owns                         | Two requote implementations; LSP one worse                                                                   |
| F113 | low      | confirmed | C1                                                  | User folder named shoreline-docs treated as docs                                                             |
| F114 | low      | partly    | E2                                                  | `:=` definition range covers unrelated text                                                                  |
| F115 | low      | confirmed | C1                                                  | Unhandled rejection on declarations update                                                                   |
| F116 | low      | confirmed | C3                                                  | tsc resolved from current folder                                                                             |
| F117 | low      | partly    | C3                                                  | Hand-written JSON-RPC framing                                                                                |
| F118 | medium   | partly    | F3                                                  | Inline deletes declaration with unmapped references                                                          |
| F119 | low      | confirmed | F3                                                  | Inline not offered for annotated const                                                                       |
| F120 | low      | confirmed | W0                                                  | Unused Prettier parsers shipped                                                                              |
| F121 | medium   | partly    | D1; C1 removes the server half                      | Two settings routes and dead supervisor/protocol parts                                                       |
| F122 | low      | confirmed | F1                                                  | Spelling fix in o['name'] removes quotes                                                                     |
| F123 | low      | partly    | F1                                                  | Unreachable Levenshtein fallback                                                                             |
| F124 | low      | confirmed | F2                                                  | Extract evaluates guarded code unconditionally                                                               |
| F125 | medium   | confirmed | F2                                                  | Extract function passes type parameters as values                                                            |
| F126 | low      | confirmed | F2                                                  | Extract name captured between insertion and use                                                              |
| F127 | low      | confirmed | F2                                                  | Extract moves control literal arguments                                                                      |
| F128 | low      | confirmed | E2                                                  | Rename allows colliding or invalid names                                                                     |
| F129 | low      | confirmed | C1                                                  | Old window's replies reach new window after reload                                                           |
| F130 | low      | confirmed | C1                                                  | --stdio server ignores exit                                                                                  |
| F131 | low      | confirmed | E2                                                  | Type Definition, folding, smart select providers gone                                                        |
| F132 | low      | confirmed | B                                                   | Format Document adds trailing newline                                                                        |
| F133 | low      | confirmed | C2                                                  | Checker failure fails whole diagnostics request                                                              |
| F134 | low      | confirmed | C3                                                  | Session temp folders left behind                                                                             |
| F135 | low      | confirmed | C2                                                  | Filter hides unreachable-code hints                                                                          |
| F136 | low      | confirmed | C2                                                  | Local assignment reported as track assignment                                                                |
| F137 | low      | confirmed | C3                                                  | Close sent before open while tsc starts                                                                      |
| F138 | low      | confirmed | A3; H checks the run                                | Run and panel disagree on casts/non-null in control arguments                                                |
| F139 | low      | confirmed | H                                                   | Top-level var writes onto sandbox global                                                                     |
| F140 | low      | confirmed | H                                                   | Syntax errors lost explanations                                                                              |
| F141 | low      | confirmed | H                                                   | readAsPatch maps shared spans repeatedly                                                                     |
| F142 | medium   | confirmed | G                                                   | buildSignalSiteTables dead code                                                                              |
| F143 | low      | confirmed | D2                                                  | First client start never settles, blocking later stop/restart                                                |
| F144 | low      | confirmed | D2                                                  | Duplicate and unused code around language client                                                             |
| F145 | low      | confirmed | D2                                                  | Language client has no tests                                                                                 |
| F146 | low      | partly    | D1                                                  | Workspace scanned twice per disk change                                                                      |
| F147 | low      | confirmed | I1                                                  | Edit tests lack parentheses and typed error cases                                                            |
| F148 | low      | partly    | I1                                                  | Repeated code across edit helpers                                                                            |
| F149 | low      | confirmed | B                                                   | requote corrupts changed case labels                                                                         |
| F150 | low      | partly    | B                                                   | requote treats labelled strings differently                                                                  |
| F151 | low      | confirmed | A1                                                  | Throwaway text evicts parse cache                                                                            |
| F152 | medium   | confirmed | B                                                   | requote and prettierQuotes lists differ                                                                      |
| F153 | low      | confirmed | I1                                                  | syntaxCheck.ts used only by a test                                                                           |
| F154 | low      | partly    | I1                                                  | Copied helpers should be shared                                                                              |
| F155 | low      | confirmed | A3                                                  | Control group lookup lost scope rules                                                                        |
| F156 | low      | partly    | E1; C1 drops the trigger                            | Typing `$` sends a trigger character that panics tsc completion                                              |
| F157 | low      | confirmed | A2                                                  | `// @ts-nocheck` no longer works in a patch                                                                  |
| F158 | low      | confirmed | A2                                                  | `@ts-ignore`/`@ts-expect-error` fail above statements using `:=`                                             |
| F159 | low      | partly    | A1                                                  | SL1000 underline spills onto the next line                                                                   |
| F160 | low      | confirmed | E1                                                  | Completion offers other open patches' exports and inserts a hashed-file import                               |
| F161 | low      | confirmed | D2; C1 checks on the server                         | Quick fixes and refactors lost the document version check                                                    |
| F162 | low      | confirmed | E2                                                  | Go to Symbol loses declarations inside a track's value                                                       |
| F163 | low      | confirmed | E2                                                  | `:=` definitions highlighted as reads instead of writes                                                      |
| F164 | low      | confirmed | A2; H checks both compilers                         | Type-only `export`/`import` fail in the compiled runtime with an error on the wrong line                     |
| F165 | low      | confirmed | C1                                                  | Reloaded window inherits old run hints and open documents                                                    |
| F166 | low      | confirmed | C3                                                  | Deleted session temp folder is never recreated                                                               |
| F167 | low      | confirmed | C2                                                  | Comment wrongly says noImplicitAny is off; the filter range is too wide                                      |
| F168 | low      | partly    | H                                                   | Running a patch can undo a simultaneous knob move                                                            |
| F169 | low      | confirmed | D1                                                  | Reload during restart backoff makes the app connect twice                                                    |
| F170 | low      | confirmed | D1; H sends the records                             | Run output hints lost when the language server restarts or is still starting                                 |
| F171 | low      | confirmed | D2                                                  | Useful comments about unchanged editor code were deleted                                                     |
| F172 | low      | partly    | D1                                                  | Slow folder scan can overwrite newer file completions                                                        |

## Appendix B: design gaps

| Gap        | Status      | Package                                                  | Requirement                                                                                                                                            |
| ---------- | ----------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| process0   | contradicts | W0                                                       | shoreline-lsp starts inside the real app (utilityProcess loads the bundle from app.asar).                                                              |
| process1   | contradicts | W0                                                       | shoreline-lsp is ESM loaded from app.asar.                                                                                                             |
| process4   | missing     | C1                                                       | Clean port lifecycle: when a port closes or is replaced, its requests stop and its documents close.                                                    |
| process5   | contradicts | C1                                                       | The server outlives one client. Stopping or restarting the client must not kill it.                                                                    |
| process6   | partial     | D1                                                       | Main to server control messages carry declarations, MIDI devices, assets, run results and compileForRuntime.                                           |
| process7   | partial     | D1                                                       | Main pushes formatting settings, including at start-up.                                                                                                |
| process8   | partial     | D1                                                       | MIDI list stays live, and workspace sample files are watched.                                                                                          |
| process9   | partial     | H                                                        | compileForRuntime(uri, version, text) reuses the open buffer's parse.                                                                                  |
| process10  | partial     | C1                                                       | The server can also run on its own with --stdio.                                                                                                       |
| process18  | doc-wrong   | J2: record only (D11)                                    | tsc has lib.*.d.ts built in, so no library files are unpacked.                                                                                         |
| process19  | missing     | D1                                                       | A build without the target's tsc must not ship silently.                                                                                               |
| process20  | partial     | D1                                                       | postPackage runs `codesign --verify --deep --strict` on the unpacked tsc.                                                                              |
| process21  | missing     | J1                                                       | Test inside a signed DMG/zip before release; e2e launches the packaged app.                                                                            |
| process22  | partial     | C3                                                       | tsc crash: detect exit, close the API, back off 100 / 500 / 2000 ms, reopen documents, refresh diagnostics and hints.                                  |
| process23  | contradicts | C3; D1 and D2 carry Retry                                | After more than 5 crashes in 60 s, pause until the user presses Retry.                                                                                 |
| process24  | partial     | C3                                                       | Requests in flight when tsc dies get ContentModified or an empty answer.                                                                               |
| process25  | partial     | C3                                                       | Overlays are re-sent exactly once after a restart.                                                                                                     |
| process26  | missing     | D2                                                       | Musician sees 'Type checker restarting…', 'Type checking paused — Retry', or 'Language service restarting…'.                                           |
| process27  | contradicts | C1                                                       | While type checking is down, syntax checks and formatting keep working.                                                                                |
| process28  | missing     | C3; D2 draws the banner                                  | Start-up self-check: the tsc file exists and answers; otherwise show a clear banner.                                                                   |
| process29  | partial     | D1                                                       | Supervisor restarts a crashed server with a new port and re-sends all state.                                                                           |
| process30  | contradicts | D2                                                       | Reconnect takes about 300–500 ms.                                                                                                                      |
| process31  | missing     | D1                                                       | Supervisor tracks tsc's PID and kills it at once when the server dies.                                                                                 |
| process32  | partial     | D1                                                       | Server crash-loop is handled and recoverable.                                                                                                          |
| process33  | missing     | D2                                                       | A thin ReconnectablePortTransport gives the client a clean close/reopen, with no duplicate registrations.                                              |
| process34  | partial     | C1                                                       | $/cancelRequest is honoured and passed on to tsc.                                                                                                      |
| process35  | partial     | C3                                                       | Hard limits on API batches: 1.5 s for hints, 3 s for refactors.                                                                                        |
| process37  | partial     | C1                                                       | Before any answer is sent, the buffer version is checked; stale answers become ContentModified.                                                        |
| process38  | doc-wrong   | D2                                                       | Versioned WorkspaceEdits make Monaco refuse a stale edit.                                                                                              |
| process39  | partial     | A1; A2 lowers it                                         | With an unfinished line, the lines around it still type-check and complete.                                                                            |
| process41  | missing     | D1                                                       | If making declarations fails, keep the last good file and log a warning.                                                                               |
| process42  | partial     | C1; D1 pushes                                            | New declarations refresh both squiggles and hints without a restart.                                                                                   |
| process43  | partial     | C3                                                       | Pin exact typescript@7.1.0-beta and keep all its calls behind one adapter in shoreline-lsp.                                                            |
| process44  | missing     | A1                                                       | Parser tests track TypeScript 7.1 syntax.                                                                                                              |
| process45  | missing     | A2: types do reach closures, so a test replaces the note | Document that `:=` values become `any` inside closures.                                                                                                |
| process46  | contradicts | W0; H does the fallback                                  | enum, namespace and parameter properties are allowed: erasableSyntaxOnly false in both places.                                                         |
| features2  | partial     | C3                                                       | Each buffer is opened exactly once in tsc, even while tsc is starting or restarting.                                                                   |
| features3  | contradicts | C1                                                       | The server keeps answering after the renderer closes its client and connects again.                                                                    |
| features5  | missing     | D2                                                       | The client debounces pulls by about 120 ms after typing.                                                                                               |
| features8  | partial     | C2                                                       | Syntax errors are merged in once, with no repeats.                                                                                                     |
| features9  | missing     | C2                                                       | Bus and send errors are rewritten in Shoreline words.                                                                                                  |
| features10 | partial     | C2                                                       | Internal errors caused by the lowering are rewritten.                                                                                                  |
| features12 | partial     | C2 (D18)                                                 | Errors that land in generated code are intercepted and rewritten (section 3.3), not lost.                                                              |
| features14 | contradicts | W0                                                       | erasableSyntaxOnly is false, so enums, namespaces and parameter properties are allowed.                                                                |
| features15 | doc-wrong   | C2 (D5)                                                  | noImplicitAny:false in the project.                                                                                                                    |
| features18 | contradicts | C1                                                       | Only real docs examples are treated as docs.                                                                                                           |
| features19 | partial     | E1                                                       | MIDI device names come straight from the cached list.                                                                                                  |
| features20 | missing     | D1                                                       | The MIDI list stays live as devices come and go, pushed by Main over parentPort (midiDevicesChanged).                                                  |
| features21 | partial     | E1                                                       | Sample and asset paths complete from the cached list.                                                                                                  |
| features22 | partial     | E1                                                       | The $group suffix offers the group list.                                                                                                               |
| features24 | missing     | E1                                                       | Completion works in an empty patch.                                                                                                                    |
| features29 | partial     | E2                                                       | Hover on the name in `seq := value` shows its type.                                                                                                    |
| features32 | partial     | E2                                                       | __SlTap is hidden.                                                                                                                                     |
| features33 | contradicts | E2                                                       | Signature help never shows generated code.                                                                                                             |
| features36 | partial     | E2                                                       | targetRange covers the declaration and stays sensible.                                                                                                 |
| features38 | missing     | E3                                                       | Module outputs (._cv, ._gate) go to their module's page.                                                                                               |
| features43 | partial     | E2                                                       | A track symbol's range covers its whole statement, so Outline and breadcrumbs follow the cursor.                                                       |
| features47 | partial     | A1                                                       | Track rename refuses invalid names.                                                                                                                    |
| features48 | partial     | E2                                                       | Track rename refuses colliding names, using checker.resolveName.                                                                                       |
| features49 | contradicts | E2                                                       | Rename never writes broken code (the row's intent, and section 5 'never corrupt').                                                                     |
| features50 | contradicts | E2                                                       | Library and global names cannot be renamed.                                                                                                            |
| features51 | partial     | E2                                                       | The track check applies only when the target really is the track.                                                                                      |
| features52 | partial     | E2; D2 shows it                                          | The refusal message reaches the user (RequestFailed message).                                                                                          |
| features56 | contradicts | F2                                                       | Extract gives code that still compiles (section 6.2: zero errors afterwards).                                                                          |
| features57 | contradicts | F2                                                       | Extract keeps the meaning of the code.                                                                                                                 |
| features58 | partial     | F2                                                       | Extract function captures free variables correctly, with types.                                                                                        |
| features59 | partial     | F2                                                       | Extraction works wherever it is valid (braceless if, statement ranges, class fields, switch, unary/update, await).                                     |
| features60 | contradicts | F3                                                       | Inline picks the right variable.                                                                                                                       |
| features61 | contradicts | F3                                                       | Inline keeps the meaning of the code.                                                                                                                  |
| features62 | partial     | F3                                                       | Inline handles common shapes.                                                                                                                          |
| features63 | partial     | F2                                                       | One api.batchContext() round trip.                                                                                                                     |
| features65 | partial     | F2                                                       | The requested kinds (context.only) are respected.                                                                                                      |
| features66 | partial     | F2                                                       | Edits touch only what changes.                                                                                                                         |
| features68 | missing     | F1                                                       | (a) Spelling fallback by similarity to names in scope.                                                                                                 |
| features70 | contradicts | F1                                                       | (c) A literal becomes $slider / $btn / $toggleBtn.                                                                                                     |
| features71 | missing     | F1                                                       | (c) Ranges, units, defaults and labels come from checker.getResolvedSignature plus the schemas.                                                        |
| features72 | contradicts | F1                                                       | (c) A control becomes a literal again, or swaps kind.                                                                                                  |
| features73 | partial     | F1                                                       | Each fix is checked to parse and carries shoreline.placeCursor after the control.                                                                      |
| features74 | partial     | F1                                                       | Spelling and quote fixes also verify they parse.                                                                                                       |
| features75 | partial     | F1                                                       | 10-22 ms p50 / 45 ms p95.                                                                                                                              |
| features76 | missing     | G                                                        | Type-based ._cv output hints show without running the patch.                                                                                           |
| features77 | missing     | G                                                        | .mono() stereo-fold hints.                                                                                                                             |
| features78 | contradicts | G                                                        | Where the type is any/unknown, fall back to the last run's records, tracked to current positions.                                                      |
| features79 | partial     | G                                                        | One batched API call.                                                                                                                                  |
| features81 | partial     | G                                                        | 8-15 ms p50 / 30 ms p95.                                                                                                                               |
| features83 | contradicts | B; C1 replaces settings whole                            | Extra Prettier options pass through.                                                                                                                   |
| features84 | missing     | B                                                        | Returns a minimal line-diff as TextEdits.                                                                                                              |
| features85 | partial     | B                                                        | Tab width comes from the user's Prettier settings.                                                                                                     |
| features88 | partial     | D2                                                       | Uses Shoreline's keybindings schema.                                                                                                                   |
| features89 | contradicts | D2                                                       | Mounting an example sends ZERO LSP messages.                                                                                                           |
| features92 | partial     | D2; E1 and E2 answer nothing                             | Read-only: no editing features.                                                                                                                        |
| features95 | missing     | C1                                                       | Before mapping any answer back, check that the buffer is still at that version; otherwise discard or return ContentModified.                           |
| features96 | partial     | C1                                                       | Cancel requests reach tsc and the reply says cancelled.                                                                                                |
| features97 | contradicts | D1                                                       | MIDI, assets and run records go Main to server over parentPort.                                                                                        |
| features98 | partial     | C1                                                       | Each feature row is tested by real behaviour, including 'zero errors after the action'.                                                                |
| liveui0    | contradicts | H                                                        | Run: compile gives back runnable JS plus a source map, and every run position points at the right text in the patch.                                   |
| liveui1    | contradicts | H                                                        | Main must not parse the source again on Run.                                                                                                           |
| liveui2    | partial     | A3; H uses it                                            | compileForRuntime returns a ready call-site literal table and the runtime uses it.                                                                     |
| liveui3    | partial     | H                                                        | Run request carries uri, version and text, so the server can reuse its parsed tree.                                                                    |
| liveui5    | contradicts | W0                                                       | Compile settings allow enum, namespace and parameter properties on the run path.                                                                       |
| liveui6    | contradicts | H                                                        | The fallback compiler (used when the server is not ready) handles the same syntax.                                                                     |
| liveui7    | partial     | H                                                        | Errors from transpileModule reach the musician.                                                                                                        |
| liveui10   | partial     | H                                                        | After a run, results go to both the renderer and shoreline-lsp.                                                                                        |
| liveui11   | contradicts | G                                                        | Run hints sit at the end of the value and follow later edits.                                                                                          |
| liveui13   | missing     | I2; B formats, D2 sends                                  | On pointerup or a mixer click, the edited code is formatted through a call to shoreline-lsp.                                                           |
| liveui14   | contradicts | I2                                                       | Slider drag is exactly one undo step: undo stop at pointerdown, closing stop at pointerup.                                                             |
| liveui15   | partial     | I2                                                       | EQ and keyframe drag is exactly one undo step.                                                                                                         |
| liveui16   | missing     | I2                                                       | Mixer edit is one atomic edit with undo stops before and after.                                                                                        |
| liveui17   | partial     | I2                                                       | During a slider/EQ/keyframe drag, every pointermove writes only the literal (60 fps, no formatting).                                                   |
| liveui18   | contradicts | I2                                                       | Drag start locates the call once through a tracked decoration, with a parse as backup; each frame stays under 0.5 ms.                                  |
| liveui19   | partial     | I2                                                       | Control discovery runs about 50 ms after edits stop, under 1 ms.                                                                                       |
| liveui20   | doc-wrong   | J2: record only                                          | The 0.2-1 ms discovery and 0.5 ms drag budgets assume a 0.3 ms parse.                                                                                  |
| liveui23   | partial     | I1                                                       | Mixer edits: mute/solo label prefix and .track({ gain, pan, sends }) are found by parseShoreline and stay correct.                                     |
| liveui24   | dropped     | D14 (owner: the mixer never edits it)                    | The mixer also rewrites the label's $suffix.                                                                                                           |
| liveui27   | partial     | B                                                        | Extra Prettier options and indent settings reach formatting.                                                                                           |
| liveui28   | missing     | I2                                                       | Tests for drags: simulated 60 fps sequences, single undo step, formatted output.                                                                       |
| liveui29   | missing     | H                                                        | Tests for the compiled run path.                                                                                                                       |
| lang1      | partial     | A1                                                       | The parser recovers from a syntax error without losing Shoreline syntax, so the rest of the patch still lowers                                         |
| lang2      | partial     | A1                                                       | The parser accepts every form of `:=` the language supports, or reports a Shoreline error                                                              |
| lang5      | doc-wrong   | A2 (D6)                                                  | No circular-type errors for normal sidechains                                                                                                          |
| lang8      | partial     | A2                                                       | Block `:=` emits `let name;` before its enclosing statement in the same block, wraps braceless branches in { }, and puts `(name = expr)` in place      |
| lang9      | contradicts | A2                                                       | `:=` in an arrow with an expression body produces valid code                                                                                           |
| lang11     | contradicts | A2                                                       | The same scoping holds in an optional-chain branch (`?.`), which the existing message lists                                                            |
| lang13     | doc-wrong   | C2                                                       | `noImplicitAny: false` gives evolving `let seq;` its exact type                                                                                        |
| lang15     | doc-wrong   | E2                                                       | Hover on the `:=` name is useful                                                                                                                       |
| lang16     | partial     | A2                                                       | Stage 2b comes from the same lowerShoreline, only dropping `export {};` and the declare header                                                         |
| lang18     | partial     | A2                                                       | The editor and the run agree on what is valid (1:1 behaviour)                                                                                          |
| lang19     | partial     | H                                                        | Stage 3 uses api.transpileModule on the running tsc with target ESNext and sourceMap true, and returns outputText, sourceMapText and diagnostics       |
| lang20     | contradicts | A2; W0 sets flags, H the fallback                        | Non-erasable TypeScript (enum, namespace, parameter properties) is allowed: erasableSyntaxOnly false in the project and in transpileModule             |
| lang24     | partial     | C1                                                       | Ranges sent back to Monaco use SpanMap fidelity correctly                                                                                              |
| lang25     | doc-wrong   | S2 (D9)                                                  | Line/column conversion uses computeLineStarts and matches Monaco and tsc                                                                               |
| lang26     | partial     | H                                                        | V8 (jsLine, jsCol) maps through the V3 source map, then SpanMap, to patch line and column, using trace-mapping                                         |
| lang27     | contradicts | A3; H uses it                                            | Position mapping does not depend on kept columns: argument and pattern spans survive the real TypeScript emit                                          |
| lang29     | partial     | H                                                        | Compile result carries jsCode, the span map and the source map; Main executes them without lowering again                                              |
| lang32     | partial     | B: regression test only                                  | Formatting a track keeps comments between the label and its expression                                                                                 |
| lang33     | partial     | J2                                                       | The language spec documents the naming rule                                                                                                            |
| lang34     | partial     | A2                                                       | Top-level `return` is invalid, reported once, and does not damage the rest of the patch                                                                |
| lang35     | missing     | J2                                                       | Users are told that top-level `return` stopped working                                                                                                 |
| lang36     | partial     | H                                                        | Real patches (docs, guide) and the documented examples run in the real compiled path                                                                   |
| tech1      | partial     | E3                                                       | No other TypeScript version in the design.                                                                                                             |
| tech2      | doc-wrong   | C3 (D11)                                                 | Find the tsc binary with the package's getExePath(), rewriting app.asar to app.asar.unpacked.                                                          |
| tech3      | partial     | D1                                                       | The platform binary is shipped in app.asar.unpacked.                                                                                                   |
| tech6      | partial     | C3                                                       | Attach the API to the same session through custom/initializeAPISession and API.fromLSPConnection.                                                      |
| tech8      | contradicts | G                                                        | Group API calls with api.batchContext().                                                                                                               |
| tech9      | partial     | C3                                                       | Use getCurrentLanguageServerSnapshot for the Shoreline rules, seeing the same text as the type check.                                                  |
| tech11     | missing     | F1                                                       | Use getResolvedSignature to learn which module argument a literal is, when offering sliders and buttons.                                               |
| tech12     | partial     | C2                                                       | Use isTypeAssignableTo for the bus/group rules.                                                                                                        |
| tech14     | contradicts | W0                                                       | erasableSyntaxOnly is false in the checker and transpileModule.                                                                                        |
| tech15     | partial     | H                                                        | transpileModule produces JS with a V3 source map.                                                                                                      |
| tech18     | missing     | A1                                                       | Use isIdentifierText to check identifiers.                                                                                                             |
| tech22     | partial     | A1                                                       | One pure-ESM parser on acorn + acorn-typescript + a Shoreline plugin; no scanner pre-pass for := or labels.                                            |
| tech28     | contradicts | C2                                                       | Merge TypeScript and Shoreline errors together for one document version.                                                                               |
| tech29     | partial     | C2                                                       | One clear message per mistake after merging.                                                                                                           |
| tech30     | partial     | C1                                                       | Cancelled requests stop their work.                                                                                                                    |
| tech32     | partial     | C1                                                       | Docs examples open in tsc lazily, at most 16 at a time; the limits live in the editor's client only (owner decision D19/tech32).                       |
| tech33     | missing     | D2                                                       | Mounting a docs example causes zero LSP messages.                                                                                                      |
| tech35     | doc-wrong   | C2 (D5)                                                  | The projects set noImplicitAny: false, under which := keeps its exact type.                                                                            |
| tech39     | contradicts | D1                                                       | MIDI devices, sample paths, run records, settings and compileForRuntime go from Main to the LSP over parentPort. The editor connection stays pure LSP. |
| tech40     | contradicts | H                                                        | The patch is parsed only in the renderer and in shoreline-lsp; Run reuses the LSP's tree.                                                              |
| tech43     | contradicts | J3                                                       | The list names EVERY place where code or work is repeated.                                                                                             |
| tech44     | partial     | C3                                                       | All TypeScript API calls sit behind one thin adapter.                                                                                                  |
| tech45     | contradicts | E3                                                       | The declarations generator emits docs-index.json next to shoreline.d.ts, from the same metadata that builds it.                                        |
| tech46     | partial     | E3                                                       | Every Docs name's definition and {@link} reaches the right page.                                                                                       |
| tech47     | partial     | E3                                                       | Looking up a page is fast and exact.                                                                                                                   |
| tests0     | partial     | A1                                                       | Unit: table tests for valid/invalid track labels, covering every prefix and suffix combination                                                         |
| tests1     | partial     | A2                                                       | Unit: block versus short-circuit `:=` scoping                                                                                                          |
| tests2     | partial     | A2                                                       | Unit: refused `:=` contexts (loop condition/update, parameter default, class field, await/yield branch)                                                |
| tests3     | partial     | A1                                                       | Unit: `$'...'` / `$"..."` detection                                                                                                                    |
| tests4     | missing     | A1                                                       | Unit: arbitrary TypeScript syntax parses. Owner decision 3 adds enum, const enum, namespace and parameter properties.                                  |
| tests5     | missing     | A2                                                       | Unit: snapshot tests of Stage 2a (check) and Stage 2b (runtime) output                                                                                 |
| tests6     | partial     | A2                                                       | Unit: invariant/fuzz tests for every lowered patch: segment order, no overlap, bounds, same text, and round-trip for every identifier and expression   |
| tests7     | partial     | A2; H through the real compile                           | Unit: V8 stack mapping tests (real node:vm): errors inside `:=` IIFEs, multi-line chains and track labels, with the exact line and column recovered    |
| tests8     | partial     | B                                                        | Unit: formatter idempotence, format(format(x)) === format(x)                                                                                           |
| tests9     | contradicts | B                                                        | Formatter must not corrupt text (enum/namespace)                                                                                                       |
| tests13    | partial     | B                                                        | Unit: comments stay attached                                                                                                                           |
| tests14    | missing     | B                                                        | Unit: user's Prettier options are passed through                                                                                                       |
| tests15    | partial     | I2                                                       | Unit: live UI tests that simulate 60fps drags                                                                                                          |
| tests16    | partial     | I2                                                       | Unit: one undo step per drag (slider, EQ, mixer)                                                                                                       |
| tests17    | partial     | I1                                                       | Unit: mixer prefix/suffix and `.track()` rewrites                                                                                                      |
| tests18    | partial     | I2                                                       | Unit: live UI output is formatted                                                                                                                      |
| tests19    | missing     | C1                                                       | Integration: tests spawn real `shoreline-lsp --stdio`                                                                                                  |
| tests20    | contradicts | W0                                                       | The built shoreline-lsp bundle starts                                                                                                                  |
| tests21    | partial     | C2                                                       | Integration: type errors; no implicit-any errors shown (D5)                                                                                            |
| tests22    | contradicts | W0; H runs them                                          | Integration: non-erasable syntax is allowed.                                                                                                           |
| tests23    | partial     | C2                                                       | Integration: top-level return rejected with TS1108                                                                                                     |
| tests24    | partial     | C2                                                       | Integration: all 10 Shoreline errors, with exact range, Shoreline wording and zero `__sl_*` leaks                                                      |
| tests25    | partial     | E1                                                       | Integration: completion (modules, chain methods, outputs, config keys, experimental, no internals, MIDI, assets)                                       |
| tests26    | partial     | E2                                                       | Integration: hover rewrites `{@link}` to command:shoreline.openDocs and re-quotes code examples                                                        |
| tests27    | missing     | E2                                                       | Integration: signature help                                                                                                                            |
| tests28    | partial     | E2                                                       | Integration: go to definition (DSL name to shoreline-docs-page:, locals, tracks and $group to the exact patch span)                                    |
| tests29    | partial     | E2                                                       | Integration: references, highlights, document symbols (with hoisted labels and $group suffixes)                                                        |
| tests30    | partial     | E2                                                       | Integration: rename (locals, `:=`, track from prefix/name/$group, invalid name refusal)                                                                |
| tests31    | partial     | F2                                                       | Integration: refactors (extract const, extract fn with free-var capture, inline) asserting formatted output, renameAtPosition and ZERO post-refactor d |
| tests32    | contradicts | F1                                                       | Integration: literal <-> control quick fixes ($slider/$btn/$toggleBtn) with schema range, units, defaults and placeCursor                              |
| tests33    | partial     | F1                                                       | Integration: spelling (TS2552/TS2551) and `$'...'` quick fixes                                                                                         |
| tests34    | contradicts | G                                                        | Integration: inline hints `‹._cv›` and `‹.mono()›`, computed before a run                                                                              |
| tests35    | partial     | G                                                        | Integration: runtime fallback hint when the type is `any`, tracked to current offsets                                                                  |
| tests36    | partial     | C1                                                       | Integration: scale and isolation (5 patches + 200 docs examples; 0 docs diagnostics, no leak into references or completions, lazy hover)               |
| tests37    | partial     | C1                                                       | Integration: declarations hot reload without a restart                                                                                                 |
| tests38    | partial     | C3                                                       | Integration: crash recovery after SIGKILL of tsc                                                                                                       |
| tests39    | missing     | C1                                                       | Integration: cancellation, stale versions and incremental didChange                                                                                    |
| tests40    | partial     | B                                                        | Integration: formatting through the LSP                                                                                                                |
| tests41    | partial     | H                                                        | Docs & Guide suite (CI): every example RUNS in the runtime                                                                                             |
| tests42    | contradicts | J2                                                       | Docs & Guide suite (CI): every example TYPE-CHECKS through shoreline-lsp with zero errors                                                              |
| tests44    | missing     | E3                                                       | CI: generated docs-index.json has a check                                                                                                              |
| tests45    | missing     | J1                                                       | E2E: launch the packaged app, checking the unpacked tsc and fuses                                                                                      |
| tests46    | contradicts | J1                                                       | E2E: suite matches the new behaviour                                                                                                                   |
| tests47    | missing     | J1                                                       | E2E: transparent editor                                                                                                                                |
| tests48    | partial     | J1                                                       | E2E: typing a patch with live squiggles                                                                                                                |
| tests49    | missing     | J1                                                       | E2E: completion for `$saw`, `.lpf`, MIDI device                                                                                                        |
| tests50    | missing     | J1                                                       | E2E: hover a DSL name and click its `{@link}` to open Docs                                                                                             |
| tests51    | partial     | J1                                                       | E2E: F12 on `$tr909.kick` opens Docs                                                                                                                   |
| tests52    | partial     | J1                                                       | E2E: F2 from the `S_` prefix renames and updates `$group` suffixes                                                                                     |
| tests53    | missing     | J1                                                       | E2E: Extract Constant goes straight into inline rename                                                                                                 |
| tests54    | partial     | J1                                                       | E2E: Quick Fix turns a number into `$slider`, with the cursor after it                                                                                 |
| tests55    | missing     | J1                                                       | E2E: drag a Control Panel slider; one Cmd+Z undoes the whole drag                                                                                      |
| tests56    | missing     | J1                                                       | E2E: keybindings.json with JSONC comments and schema completions                                                                                       |
| tests58    | missing     | J2                                                       | TESTING.md describes the new suites                                                                                                                    |
