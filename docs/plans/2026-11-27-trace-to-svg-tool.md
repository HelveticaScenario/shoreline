# Trace tool: picture or video → SVG for `$svg`

Status: **images built on `feature/trace-tool`; video is next and gets its own design.** Builds on `$svg` and `crates/modular_core/src/drawing.rs` from `feature/svg-trace`, which is not on master yet.

## Goal

A modal in Shoreline opens a picture from the workspace, traces it with live controls, and saves an SVG that `$svg` draws on `$scopeXY`:

```js
const pen = $svg('/pictures/bird.trace.svg', $ramp('20hz'));
$scopeXY($left(pen), $right(pen));
```

The file is `<svg viewBox="0 0 W H"><g><path d="…"/></g></svg>`, one path holding every stroke as a subpath, in the order the pen draws them, with vtracer's curves kept as cubics. A video will add one top-level `<g>` per frame.

## How it works

- **Entry:** "Trace to SVG..." on a picture in the file explorer's context menu.
- **Picture:** the renderer fetches the file as a blob (a blob is same-origin, so the canvas stays readable), shrinks it to the trace resolution and sends its RGBA over IPC.
- **Tracing:** `crates/modular/src/trace/` holds a napi `TraceSession` wrapping a `vtracer::Session`. `render(options)` is an `AsyncTask` on the libuv pool, never the JS thread. The session keeps the segmentation, so a curve control re-runs only the curve stages, and a new render cancels the one before it.
- **Strokes** (`trace/strokes.rs`): every subpath becomes a stroke of lines and cubics. Strokes shorter than the minimum are dropped and the longest kept up to the maximum. Then they're ordered from the top left, nearest entry first: an open stroke is reversed when its far end is nearer, and a closed one is rotated to start at the nearest of 16 of its vertices. Ordering is what keeps jumps short, and `$svg` draws a jump as nothing, the pen simply moving on.
- **Preview:** the SVG text goes through `$svg`'s own `Drawing::from_svg` and is sampled at 4096 points, so the preview is exactly what `$svg` will draw. The renderer draws each segment's light spread along its length, as `$scopeXY`'s beam does, so jumps show faint.
- **Saving:** the renderer writes the SVG text with the existing workspace file write, beside the picture as `<name>.trace.svg`.

## vtracer

`vtracer = "=1.0.0-alpha.4"` (2026-08-29), pinned exactly because it is an alpha. 0.6.5 is a CLI crate pulling in `image 0.23` and `clap 2`. The 1.0 line is a library with no I/O that also builds to wasm32. It provides `Session` caching, `CancelToken`, a `VectorDoc` read directly with no SVG round trip, binary clustering with a fixed or adaptive threshold, colour clustering and watershed. MIT/Apache, compatible with AGPL.

Measured (scratch probe, release build, M-series, 1024×768 synthetic line art with noise and a gradient band, `Cutout`):

| clustering | first render | curve param change | speckle change | paths |
| ---------- | ------------ | ------------------ | -------------- | ----- |
| binary     | 23 ms        | 16 ms              | 33 ms          | 1     |
| watershed  | 144 ms       | 39 ms              | 80 ms          | 7     |
| colour     | 1.69 s       | 260 ms             | 1.45 s         | 3442  |

The renderer-side WASM build (`@visioncortex/vtracer`) was set aside: ordering and the `$svg` preview are Rust, so tracing beside them in the addon keeps one implementation.

**It traces outlines, not centerlines.** A silhouette traces as wanted. An inked line w px wide comes back as a thin loop around both of its edges, so the scope draws it twice, w px apart. A centerline mode (threshold → thinning → skeleton walk → curve fit) is a later PR. Colour modes use `Cutout`, so only the visible part of each region is traced; a scope cannot hide one shape behind another.

## Controls

| Group   | Control                                                                                                                        |
| ------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Picture | resolution; invert (light lines on a dark ground)                                                                              |
| Shapes  | dark lines (threshold, or adaptive with sensitivity) / regions (detail) / colours (slow: precision, layer difference); speckle |
| Strokes | shortest; most (keeps the longest)                                                                                             |
| Curves  | smooth curves / straight edges / pixels; for curves: corners, segment length, splice, simplify                                 |

A readout shows the stroke count, the jumps as a share of the drawn length, and the trace time.

## Video (next, own design)

Each sampled frame becomes one top-level `<g>` in the same SVG. Open questions for that design:

- Decoding: a hidden `<video>` seeked frame by frame onto a canvas needs no ffmpeg and plays every codec the app plays; WebCodecs is the upgrade if seeking is too slow.
- Frame coherence: fit every frame by the video's frame, not its own extent, so the drawing keeps its place; chain each frame's stroke order from the previous frame's start, so loops keep their start and direction.
- How `$svg` plays the frames: which `<g>` a signal selects, and whether neighbouring frames blend.
- Size: `$svg` limits a file to 4 MB. The bird above is 9 KB a frame, so a few hundred frames fit; a busy picture is much larger.

## Later

Centerline mode for line art; auditioning in the modal through the live engine.
