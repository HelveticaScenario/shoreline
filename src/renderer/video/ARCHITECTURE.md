# Video architecture

A patch can draw as well as sound: calls such as `$v.osc(…)`, `$v.video(…)` and
`$v.out(…)` describe a picture. Main turns them into shaders, programs that run
on the GPU for every pixel, and the editor window draws the picture behind the
code with WebGPU. Audio signals and controls can drive the picture, and the picture
can drive audio signals. A second window can show it to an audience.

**Covers:** `src/renderer/video/`, `src/renderer/app/video/`, `src/renderer/performance/`, `src/shared/video/`, `src/main/dsl/video/`, `src/main/videoBridge.ts`, `src/main/videoTapSlots.ts`, `src/main/mediaProtocol.ts`, `src/main/performanceWindow.ts`, `src/main/syphon/`, `native/syphon-bridge/`, `crates/modular_mod_utilities/src/video_tap.rs`

## From patch to picture

The [map](../../../ARCHITECTURE.md) covers a whole run. Video adds these steps:

1. **Collect.** Each `$v` call adds a node to a graph
   (`src/main/dsl/video/VideoGraphBuilder.ts`). When the patch has run,
   `src/main/dsl/video/videoPasses.ts` splits the graph into **passes**: the
   picture, each preview, and one for the frame delays the picture leaves out.
   Each pass keeps only the nodes it needs. For each audio signal they read,
   the builder adds a hidden `_videoTap` module to the patch.
2. **Compile.** `src/main/dsl/video/compilePass.ts` turns each pass into a WGSL
   shader of its own. WGSL is WebGPU's shader language.
3. **Place.** `src/main/videoTapSlots.ts` gives each tap one of the engine's
   numbered slots, keeping the slot of a signal that is already playing.
4. **Send.** Once the engine has accepted the patch, `src/main/videoBridge.ts`
   sends the renderer the shaders with the id of their update.
5. **Build and wait.** `VideoProgram.ts` builds a GPU pipeline for each pass, and
   `shaderGate.ts` holds them until the engine reports that update applied.
6. **Draw.** `VideoRenderer.ts` draws a frame on every display refresh, painted
   by `PicturePainter.ts`.

`src/shared/video/videoGraph.ts` defines the graph and its compiled passes.

## From graph to shader

Every video signal is a color with an alpha at each pixel. An input that wants a
number takes the color's brightness. Each kind of node is defined in
`src/main/dsl/video/modules/`: its inputs, and the WGSL for its value.

Most nodes become one line, computed once per pixel and shared by whatever reads
it. A blur or a warp reads its input at other coordinates, so that input also
becomes a function that runs again for each sample taken. Nesting multiplies the
cost, so the compiler counts evaluations and refuses a pass that is too
expensive.

A shader numbers its nodes, textures and uniform slots for itself, by first use. So
its text depends on its own pass alone, but for the rows of the audio history, which
are numbered over the patch. `PipelineCache.ts` keeps the live pipelines by that text:
after an edit, only the passes it changed compile.

Numbers that change without a new shader live in **uniforms**, a small buffer
written before each frame: the time, the picture's size, and a slot for each
control or audio signal. `SlotBank.ts` holds the patch's slots, and copies those
each pass reads into that pass's part of the buffer.

## Audio in the picture

An audio signal reaches the shader as its value at this moment, in a uniform
slot, or as a stretch of recent samples, in a row of the **history** texture.
`$v.fromAudio` and `$v.scopeXY` use the history. `ScopeBeams.ts` draws the
scopes into textures of their own before the picture.

```
_videoTap (audio thread) → ring buffer → main → renderer, once per frame
```

Each tap writes its samples into a fixed ring, numbered by engine position, so
the same position is the same moment in every tap. The renderer asks for what is
new and `TapStream.ts` plays it back. Samples arrive in bursts, so one shared
cursor moves through them smoothly, trailing the newest by a little more than
the longest recent gap between bursts. All signals are read at that cursor, so
they stay in step with each other.

## Switching shaders

Until the engine applies the update, the old shader goes on drawing, and
main serves the taps of both. If the engine has switched and the new shader is
still building, the last frame stays up. A discarded update drops its shader.

What both shaders use survives the switch. Each tap slot carries a stamp
that changes with its signal, so signals with the same stamp keep their samples
(`AudioInputs.ts`). A video file that is still used keeps playing. Frame delays
and scopes are named by the binding they are written in and their place in it
(`v/1` is the first in `v`), so they keep their pictures when code moves around
them. The first new frame waits until every signal it reads has samples.

## Controls

A slider or button read directly by a `$v` call has its own uniform slot, with
no tap. A move goes to main, which sets the engine and sends the renderer the
new value. The renderer sets it in both the live shader and the one waiting, finding
the slot by module id. A control that passes through other modules arrives as an
audio signal.

## Images, videos and cameras

`SourceTextures.ts` loads media and copies each new frame to the GPU. Workspace
files come from `src/main/mediaProtocol.ts`, and cameras and screens from
`liveSources.ts`. A source is blank until it loads.

Videos play in muted media elements. They pause when the engine stops, and go
back to their loop start when it starts again, as does the shader's time. They
follow real time, not the tempo. A video's sound is separate: the engine plays
the decoded file from its own position (`crates/modular_mod_core/src/samplers/media_audio.rs`),
and nothing corrects drift between the two. A patch that must follow the picture
reads `_playhead`, which the renderer sends to the engine each frame it draws.

## Drawing a frame

Each frame, `VideoRenderer.ts` moves the cursor, then the painter draws the
scopes, the picture, the remaining frame delays and any previews. While the
engine is stopped the picture holds still.

- **Frame delays** hold the previous frame for feedback, buffers and
  `$v.frameDelay`. `FrameStore.ts` keeps two textures for each, reads one, writes
  the other, and swaps them. The first pass that reads a delay stores it, so the
  picture does whenever it can. Every pass reads the previous frame, whatever
  order they draw in.
- **Resizing** redraws the frame delays and the scopes' trails at the new size, so
  they carry on.
- **Previews** are small extra passes, copied back from the GPU
  (`PreviewCapture.ts`) and shown under their `$v.preview` call
  (`src/renderer/components/monaco/videoPreviewViewZones.ts`).
- **`toCV`** uses such a pass too, and sends the average of a region of it to a
  `$signal` module in the engine.

## The Performance Window

The editor opens this window itself (`PerformanceOutput.ts`), and main handles
its shape and fullscreen (`src/main/performanceWindow.ts`). The picture is drawn
once, in the editor window, at the performance window's resolution. Each frame
is copied across, and the code is drawn over it by
`src/renderer/performance/PerformanceCode.ts`. While it is open, main keeps the
editor window drawing at full rate in the background.

## Syphon

On macOS, Syphon shares live pictures between apps. `src/main/syphon/SyphonBridge.ts`
starts a helper program (`native/syphon-bridge/`) that captures a whole window,
code included, and publishes it. It can publish the editor or the Performance
Window. It needs macOS 14 or later and the Screen Recording permission. The
bridge restarts a helper that crashes, up to a limit.

## When something fails

| Failure                                        | Result                                                                                                             |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| The graph cannot compile, or asks for too much | The run is refused; sound and picture carry on                                                                     |
| WebGPU rejects a pass                          | The sound updates and the error shows; the picture clears only if it was the rejected pass                         |
| A file, camera or screen will not open         | The error shows and the rest of the picture draws                                                                  |
| The GPU device is lost                         | `src/renderer/app/video/VideoBackdrop.tsx` makes a new renderer from the latest shader; feedback starts from black |

## Rules

- **A shader draws only with the patch it was compiled with.** In another
  patch its slots carry other signals.
- **Values sent back to the engine carry their update id.** Main drops those
  from a shader that is not live, or they would land on the next patch's module
  of the same id.
- **Read all signals at the shared cursor.** Newest samples come in bursts, and
  an XY scope needs both its signals at the same moment.
- **Change bindings in `src/shared/video/uniformLayout.ts`.** The compiler and
  the renderer both number a pass's resources from it; they must agree.
- **Keep the tap limits equal in TypeScript and Rust.** Both
  `src/shared/video/videoGraph.ts` and
  `crates/modular_mod_utilities/src/video_tap.rs` state them.
- **Count every texture.** The frame delays, history, media and scopes a pass
  reads share one WebGPU limit. `src/main/dsl/video/videoLimits.ts` checks each
  pass, for a clear error.
- **Change `generation` whenever a texture is replaced.** A pass's links to its
  textures are rebuilt only when that number changes.
