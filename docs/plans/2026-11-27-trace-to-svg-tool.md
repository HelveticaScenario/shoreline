# Trace tool: picture or video → SVG for `$svg`

Status: **images built on `feature/trace-tool`; video designed below.** Builds on `$svg` and `crates/modular_core/src/drawing.rs` from `feature/svg-trace`, which is not on master yet.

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

## Video

Status: **designed and signed off.** Two PRs: `$svg` learns to play frames, then the tool learns to trace a video.

### The file

One SVG, one top-level `<g>` per frame, in time order:

```xml
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360" data-fps="12">
  <g><path d="M … C …" fill="none" stroke="black"/></g>
  <g><path d="M … C …" fill="none" stroke="black"/></g>
  …
</svg>
```

- Every top-level `<g>` is a frame. `data-fps` on the root gives the frame rate the tool sampled at; a file without it plays one frame a second, so a drawing animated by hand as Inkscape layers counts its layers in seconds.
- A file with no top-level `<g>`, or only one, is one frame, so every drawing `$svg` reads today plays as before (the plover is a bare `<path>`).
- Anything at the top level outside a `<g>` is drawn in every frame, like a background.
- `usvg` keeps every `<g>` element as its own group (checked in usvg 0.50's `convert_group`), so frames survive parsing. A frame with nothing traced still gets its `<g>`; a test pins that an empty group still counts as a frame.
- Every frame shares one fit: the union of all frames' bounds is fitted to ±5 V, so the subject keeps its size and place as it moves. Fitting each frame by its own bounds would make the picture pump in and out.

### Playing it: `$svg` (PR 1)

```js
const pen = $svg('/clips/dancer.trace.svg', $ramp('20hz'), {
    frame: $ramp('0.1hz').range(0, 10), // seconds: plays a 10 s clip at normal speed
});
$scopeXY($left(pen), $right(pen));
```

- **`frame`**: an optional signal in seconds into the clip, the frame shown being `floor(frame × fps)`. It wraps both ways, so time past the end starts the clip again and negative time counts back from the end; any rising signal loops the clip, and a falling one plays it backwards. Unset, it holds the first frame.
- **`switch`**: when a change of frame takes effect. `'wrap'` (the default) latches each lane's frame when `phase` crosses from the end of a pass back to its start, so every pass draws one whole frame. `'now'` switches on the sample `frame` moves, so a pass can draw part of one frame and part of the next. At a 20 Hz drawing rate and 12 fps video, `'wrap'` draws each frame once or twice.
- **No blending between frames.** Two traced frames have different strokes, so blending point by point is a scramble, not a morph. Hard cuts are what the video shows anyway.
- `Drawing` holds one table per frame, still 8192 points each: 72 KB a frame with the lift flags, so 300 frames are about 22 MB, made on the main thread when the params deserialize.
- **Parse cost**, measured: `usvg` reads about 0.11 ms per KB (300 bird-sized frames, 2.6 MB, in 34 ms, before resampling). `$svg` re-reads the text on every patch update. If a long clip makes edits feel slow, `Drawing` keeps finished tables by content hash, the way `WavCache` keeps decoded wavs; I'd measure a real 300-frame clip in the PR before adding that.
- **Size:** `$svg` reads at most 4 MB, since the file's text goes into the patch. That is about 400 frames of the bird, but a busy frame can be 100 KB. PR 1 keeps the limit; the tool shows the file size and warns past it. Lifting it means loading drawings by path in Rust, as wavs load, which is its own change.
- Changelog: `$svg` is unreleased, so this edits its pending `New` entry rather than adding one.

### Tracing it: the tool (PR 2)

- **Entry:** "Trace to SVG..." on video assets too (`mp4`, `webm`, `mov`, `m4v`, `ogv`).
- **Decoding** in the renderer: a hidden `<video crossOrigin="anonymous">` on the media URL; the media protocol already sends `Access-Control-Allow-Origin: *`, so frames drawn from it stay readable without loading the whole file into memory. For frame `i`, seek to `in + i / fps`, wait for `seeked`, draw it onto an `OffscreenCanvas` at the trace resolution and read its pixels. Plays every codec the app plays (H.264, HEVC, VP8/9, AV1; not ProRes). No ffmpeg.
- **Controls** added for video: a scrub bar that picks the frame shown and tuned live (the same session as a picture), the frame rate to sample (6, 8, 12, 15, 24; default 12), and in and out points.
- **Trace all frames:** a batch with a progress bar and Cancel. Each frame gets a fresh session (traced in about 25 ms in dark-lines mode, plus the seek), its path data is kept, and its pixels are dropped. 10 s at 12 fps is about 120 frames, a few seconds.
- **Coherence:** each frame's stroke order starts where the previous frame's first stroke started (a `from` point in the trace options) instead of the top left, so a loop keeps its start point from frame to frame. The preview and the readout use the union fit, as `$svg` does.
- **Result preview:** the scope view plays the traced frames at the sampled rate, each frame drawn through `$svg`'s parser, and the readout shows frame count, file size against the 4 MB limit, and the slowest frame's trace time.
- **Saving** writes `<name>.trace.svg` with `data-fps`, and offers a snippet whose `frame` is a `$ramp` at one cycle per clip length, ranged to the clip's seconds.

### Decided

- `frame` is in seconds and wraps both ways.
- Every top-level `<g>` is a frame.
- Both ways of switching, chosen by `switch`, with `'wrap'` the default.
