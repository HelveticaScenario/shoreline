# Testing Guide

Shoreline is an Electron app (React/TypeScript renderer) on a Rust DSP engine. Tests run in three layers.

| Change type            | Test command                                 |
| ---------------------- | -------------------------------------------- |
| Rust DSP modules       | `pnpm test:rust:changed` or `pnpm test:rust` |
| DSL factories/executor | `pnpm test:unit`                             |
| N-API bindings         | `pnpm test:unit`                             |
| Renderer UI/UX         | `pnpm test:e2e`                              |
| Everything             | `pnpm test:all`                              |

## Rust tests

- **Command:** `pnpm test:rust:changed` runs `cargo test` only for workspace crates affected by the current diff (propagating dependencies upward). `pnpm test:rust` runs the full workspace suite. Run `cargo test -p <crate>` to test a single crate directly.
- **Location:** unit tests sit beside the code in each crate's `src/`; integration tests live in `crates/modular_core/tests/` (cross-category/full-patch suites), `crates/modular_pattern/tests/` (`peggy_parser_parity.rs`, `sp_combine_strudel_parity.rs`), `crates/modular_mod_drums/tests/`, and `crates/modular_mod_mi/tests/`. Notable suites:
    - `constructors.rs` — every module constructs, validates its params and renders. A module with a required param needs a `minimal_params` case here. Behaviour of single modules is in domain files beside it (`oscillators.rs`, `utilities.rs`, `keyframes.rs`, `delay_read.rs` and others).
    - `block_<module>.rs` — a block module's Block and Sample paths agree bit for bit and stay allocation-free, using the harness in `tests/block_common`.
    - `bounds.rs` — output bounds stay in lock step with their samples on every read path.
    - `input_metadata.rs` — module param metadata has the required shape and order.
    - `swap_glides.rs`, `connect_alloc_free.rs` — patch updates glide changed params and allocate nothing on the audio thread.
    - `crates/modular_pattern/tests/peggy_parser_parity.rs`, `sp_combine_strudel_parity.rs` — the mini-notation parser and pattern combinators match their JS references.
- Multi-module patches are built with `Patch::from_graph()`, a test-only helper, so no audio thread is needed.
- **Benchmarks:** `cargo bench -p modular_core --bench patch_bench` (also `drums_bench`, `mix_bench`, `overdrive_bench`).

## Vitest unit and integration tests

- **Command:** `pnpm test:unit` (`vitest run`). Requires the native module; `pnpm build-native-test` is the quickest build of it.
- **Config:** `vitest.config.mts`. Tests run in a single forked process because the N-API module cannot load in worker threads.
- **Location:** `src/**/*.test.ts(x)`, mostly in `__tests__` folders beside the code, and `crates/modular/__test__/napi.test.ts` for the N-API boundary. Notable suites:
    - `src/main/dsl/__tests__/executor.test.ts` — DSL source to `PatchGraph`, without Electron.
    - `patchCompiler.test.ts` — what compiling a patch refuses, and that the suites compile as the language server does. Tests run patches through `runPatch.ts`, which asks the real `tsc`, started once per worker. Vitest gives each test file a worker of its own.
    - `src/lang/__tests__/` and `src/lang/runTable/__tests__/` — the language itself: parsing and recovery, validation, lowering (`loweringRuns.test.ts` runs what each shape lowers to), span maps, scopes and formatting.
    - `src/lsp/__tests__/` — every editor feature, asked of the real server driving the real `tsc`. `lspTestHarness.ts` connects a client in-process; `stdioHarness.ts` builds the server and runs it as a process of its own (`builtServer.test.ts`). `tscBridge.recovery.test.ts` kills `tsc` and checks that it comes back.
    - `src/main/languageService/__tests__/supervisor*.test.ts` — how Main starts, restarts and talks to the server, and how runs wait for it, on a fake `utilityProcess`.
    - `src/renderer/components/monaco/languageServer/` — the editor's side of the connection, on a fake port.
    - `generatedExampleValidity.test.ts` and `docsExamples.test.ts` — every example in the docs, the guide and the DSL's declarations (`patchExamples.ts`) runs as a valid patch, and checks without an error as the editor shows it.
    - `referenceDocs.test.ts` — every module's and global's docs have the required shape, and every example is formatted as Format Document prints it.
    - `globalDocs.test.ts` — each global's and DSL-built module's docs match its declarations, and the generated typings declare every such function as documented.
- **Fixtures:** `pnpm gen:dsl-ranged-fixture` and `pnpm gen:parser-parity-fixture` regenerate the fixtures the Rust tests compare against. CI fails if the committed parser-parity fixture differs from a fresh run.

## Playwright E2E tests

- **Command:** `pnpm test:e2e` (`playwright test`).
- **Config:** `playwright.config.ts`. Tests run one at a time, since each file launches its own app instance. A Vite dev server serves the renderer on the port written into the build in `.vite/build` (`e2e/devBuild.ts`), and a server already on that port is reused, so check that it is this checkout's.
- **Prerequisite:** the Vite main/preload bundles in `.vite/build`. Run `pnpm start` once to create them; without them a test run stops and says so, while `npx playwright test --list` and `pnpm knip` still work.
- **Fixtures:** `e2e/fixtures.ts` launches Electron with a temporary workspace and profile, `MODULAR_BACKGROUND_LAUNCH=1`, and audio on the `BlackHole64ch` loopback device, so tests never steal focus, touch your running instance or reach your speakers.
- **Location:** `e2e/*.test.ts` and `e2e/tests/*.test.ts`.
- With `E2E_TEST=1`, the renderer exposes `window.__TEST_API__`, including:
    - `newUntitledFile()` — open a buffer. The test workspace starts with none, and `setEditorValue` and `executePatch` do nothing without one, so call `openUntitledBuffer(window)` from the fixtures first.
    - `getEditorValue()` / `setEditorValue(code)` — read and write the Monaco editor.
    - `executePatch()` / `getLastPatchResult()` — run the patch and read the DSL result, including errors.
    - `getScopeData()`, `getVuMeterData()`, `getAudioHealth()`, `isClockRunning()` — observe audio.
- `e2e/patchEditor.ts` holds the steps the editor tests share. The `language-*`, `code-actions` and `panel-drags` specs drive the language server in the running app.
- The agent shell may export `ELECTRON_RUN_AS_NODE`, which breaks Playwright's Electron launch; run `env -u ELECTRON_RUN_AS_NODE pnpm test:e2e` if launch fails with `bad option: --remote-debugging-port=0`.

## Packaged app

`node scripts/test-packaged.mjs [folder] [--no-launch]` tests the app `pnpm package` made: its fuses, the type checker unpacked beside the archive, one error, one completion and one run in the real window, and nothing left running after it quits. Launching needs a display and an audio output; `--no-launch` checks the files alone.

## CI

`.github/workflows/ci.yml` runs on every PR: the native build, `pnpm test:unit` and the parser-parity check in one job; affected-crate `cargo test` (`scripts/test-rust-affected.mjs --base <sha>`, or full workspace on pushes to `master`), `cargo fmt --all -- --check` and `cargo clippy --workspace --all-targets` in another. `.github/workflows/proof.yml` runs `pnpm prove` on a PR that changes the session kernel or its proof. E2E tests run locally only. `.github/workflows/release.yml` tests each packaged app; Windows runners have no audio output, so there it checks the files alone.

## Audio-thread allocations

`pnpm build-native-alloc` builds the engine with an allocation detector that reports any heap allocation on the audio thread to stderr. See AGENTS.md for how to read its output.
