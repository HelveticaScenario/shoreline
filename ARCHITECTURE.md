# Shoreline architecture

Shoreline is a modular synthesizer you play by writing code. A patch is a text
file: its lines name tracks and patch modules together, and pressing Update
swaps the new version into the sound that is playing, on a bar, a beat or right
away, without a click. A patch can also draw video, and several people can play
one patch together over the internet.

This page is the map: what the parts are, how they talk, and the rules that
hold everywhere. Each area has a page of its own, beside its code:

- [The language](src/lang/ARCHITECTURE.md): parsing, checking and lowering a
  patch.
- [Patch runs](src/main/dsl/ARCHITECTURE.md): from a patch's text to an update
  that plays.
- [Patterns](crates/modular_pattern/ARCHITECTURE.md): from pattern text to
  notes.
- [The audio engine](crates/modular/ARCHITECTURE.md): swapping patches, the
  clock, devices and recording.
- [Modules](crates/modular_runtime/ARCHITECTURE.md): what a module is, and how
  signals flow between them.
- [The interface](src/renderer/ARCHITECTURE.md): the editor, the mixers and the
  panels.
- [The language server](src/lsp/ARCHITECTURE.md): errors, completions, refactors
  and compiling.
- [Video](src/renderer/video/ARCHITECTURE.md): from a patch to a picture in time
  with the sound.
- [Sessions](src/main/session/ARCHITECTURE.md): playing one patch together.
- [Whose edit is whose](src/main/session/changes/ARCHITECTURE.md): why one
  performer's code never affects another's update, and the proof of it.
- [History](src/main/history/ARCHITECTURE.md): what each patch played,
  and going back to it.

## Processes and threads

```mermaid
flowchart LR
    subgraph renderer["Renderer (React, Monaco, WebGPU)"]
        ui["Editor, mixers, panels, scopes, video"]
    end
    subgraph main["Main process (Node)"]
        app["Files, patch runs, sessions"]
        api["Engine API (Rust, N-API)"]
        workers["Worker threads: decode assets, build modules"]
    end
    subgraph lsp["Language server (utility process)"]
        server["shoreline-lsp"]
        tsc["tsc 7 (child process)"]
    end
    audio["Audio thread (Rust)"]
    peers["Other performers"]

    ui <-->|IPC| app
    ui <-->|"LSP over a MessagePort"| server
    app -->|compile for a run| server
    server <--> tsc
    app --> api
    api --> workers
    api -->|command queue| audio
    audio -->|"garbage queue, meters, scopes"| api
    app <-->|Hyperswarm| peers
```

| Part            | Does                                                                                               | Starts at                     |
| --------------- | -------------------------------------------------------------------------------------------------- | ----------------------------- |
| Renderer        | Everything on screen, including the video a patch draws                                            | `src/renderer/renderer.tsx`   |
| Preload         | The only door between the renderer and main                                                        | `src/preload/preload.ts`      |
| Main            | Owns the engine, the files and the session; runs patches                                           | `src/main/main.ts`            |
| Language server | Checks patches as you type and compiles them for a run                                             | `src/lsp/entry.ts`            |
| Engine          | Builds modules and plays them                                                                      | `crates/modular/src/lib.rs`   |
| Audio thread    | Computes every sample; everything else exists to hand it finished work and take back what it drops | `crates/modular/src/audio.rs` |

## What happens when…

### …you press Update

1. The renderer sends the patch's **text** to main
   (`src/renderer/app/hooks/usePatchRunner.ts`).
2. Main decodes the samples, drawings and video sound the text names, on worker
   threads (`src/main/slotRunExecution.ts`).
3. The language server compiles the patch to JavaScript
   (`src/lsp/runtimeCompiler.ts`).
4. Main runs that JavaScript in a sandbox (`src/main/dsl/executor.ts`). Each
   `$saw(…)` adds a module to a **patch graph**: plain data listing modules,
   their parameters and cables.
5. Modules are matched to the ones that are playing, so that those you kept
   carry on from where they were (`src/main/enginePlacement.ts`).
6. The engine validates the graph and builds every module on a worker thread
   (`crates/modular/src/prepared_patch.rs`).
7. The finished patch goes to the audio thread, which waits for the bar or beat
   and swaps it in. The old patch goes back through the
   garbage queue, to be freed off the audio thread.

An error at any step refuses the whole update, and the patch that is playing
carries on.

### …you drag a slider

The new value goes straight to the engine, without a run: the engine rebuilds
the one module that holds it, which glides to it. The code changes too, so the
next run starts from what you hear. An update that was still compiling when you
moved the slider takes the move on when it lands
(`crates/modular/src/edit_replay.rs`).

### …you mute or solo a track

The track's mixer sends the click, and the engine decides which tracks are then heard,
and which video tracks show (`crates/modular/src/mixer_gates.rs`). The renderer
shows the engine's answer and writes the click into the track's label. The faders
and blends of the video mixer take the same way, and are written as options of the
track (`crates/modular/src/video_mixer_edits.rs`).

### …a scope or a meter moves

The audio thread writes samples and levels into buffers made for them in
advance. The renderer asks main for them every frame and draws them over the
editor and in the audio mixer.

### …a patch draws video

The run also gives a shader for each video track (`src/shared/video/videoGraph.ts`).
The renderer draws the tracks with WebGPU, places and blends them as their
options say, and lays them over one another
(`src/renderer/video/VideoRenderer.ts`). It keeps drawing the old picture until
the engine reports the update applied (`src/main/videoBridge.ts`), so picture and
sound change together.

### …someone joins your session

They connect to the host, who has the shared text and the shared clock. Each
computer compiles and plays the patch itself: text, control moves and samples
cross the network, never audio. See
[Sessions](src/main/session/ARCHITECTURE.md).

## Where things live

| Folder              | Holds                                                                           |
| ------------------- | ------------------------------------------------------------------------------- |
| `src/lang/`         | The Shoreline language; the only place that knows its syntax                    |
| `src/lsp/`          | The language server: completions, hovers, errors, refactors, compiling for runs |
| `src/main/`         | Main process: windows, files, runs, devices                                     |
| `src/main/dsl/`     | What patch code calls: `$saw`, `.lpf()`, patterns, the graph they build         |
| `src/main/session/` | Multiplayer sessions                                                            |
| `src/main/history/` | What each patch played                                                          |
| `src/preload/`      | The bridge between renderer and main                                            |
| `src/renderer/`     | The interface: editor, mixers, panels, docs, video                              |
| `src/shared/`       | Types and pure functions more than one process uses                             |
| `crates/`           | The engine and its modules                                                      |
| `e2e/`              | Tests that drive the real app                                                   |

The Rust crates build on each other in layers; a crate uses only crates in
its own row or the rows above:

| Layer             | Crates                                                                                                                                                                      |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sound and pattern | `crates/modular_dsp_common/`, `crates/modular_filters_fx_dsp/`, `crates/modular_drums_dsp/`, `crates/modular_mi_dsp/`, `crates/modular_pattern/`                            |
| Module runtime    | `crates/modular_derive/`, `crates/modular_runtime/`                                                                                                                         |
| Modules           | `crates/modular_mod_core/`, `crates/modular_mod_drums/`, `crates/modular_mod_filters/`, `crates/modular_mod_fx/`, `crates/modular_mod_mi/`, `crates/modular_mod_utilities/` |
| Engine            | `crates/modular_core/` gathers the modules; `crates/modular/` plays them and is what main loads                                                                             |

A module is written once, in Rust. Its parameters, types, docs and completions
in the editor are all generated from that one definition
(`src/main/dsl/typescriptLibGen.ts`).

## Rules that hold everywhere

- **The audio thread never allocates, frees or waits.** Memory is made
  before a patch reaches it, and freed after the patch has come back.
- **Only the audio thread touches a playing patch.** Everyone else sends it
  commands.
- **What you hear is decided in Rust.** TypeScript asks and shows the answer.
- **An update lands whole or not at all.**
- **One place knows the syntax.** New syntax goes in `src/lang/`.
- **The code is the truth.** Panels, faders and sliders edit the patch's text;
  nothing it plays from is saved anywhere else.
- **History watches, and never decides.** Playing and saving do not wait for it
  or read it.

`AGENTS.md` has the working rules: commands, module lifecycle, conventions and
releases.
