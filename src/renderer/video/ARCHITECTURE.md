# Video architecture

A patch can draw as well as sound: calls such as `$v.osc(…)` and `$v.video(…)`
describe pictures, and a label on one, as in `back: $v.osc(10)`, makes it a
**video track**. Main turns them into shaders, programs that run on the GPU for
every pixel, and the editor window draws the tracks over one another behind the
code with WebGPU. Audio signals and controls can drive the picture, and the picture
can drive audio signals. A second window can show it to an audience.

**Covers:** `src/renderer/video/`, `src/renderer/app/video/`, `src/renderer/performance/`, `src/shared/video/`, `src/main/dsl/video/`, `src/main/videoBridge.ts`, `src/main/videoTapSlots.ts`, `src/main/mediaProtocol.ts`, `src/main/performanceWindow.ts`, `src/main/syphon/`, `native/syphon-bridge/`, `crates/modular_mod_utilities/src/video_tap.rs`

## From patch to picture

The [map](../../../ARCHITECTURE.md) covers a whole run. Video adds these steps:

1. **Collect.** Each `$v` call adds a node to a graph
   (`src/main/dsl/video/VideoGraphBuilder.ts`). When the patch has run,
   `src/main/dsl/video/videoPasses.ts` splits the graph into **passes**: each
   track, the main function, each preview, and one for the frame delays the others
   leave out.
   Each pass keeps only the nodes it needs. For each audio signal that a pass or
   an option of a track reads, the builder adds a hidden `_videoTap` module to
   the patch.
2. **Compile.** `src/main/dsl/video/compilePass.ts` turns each pass into a WGSL
   shader of its own. WGSL is WebGPU's shader language.
3. **Place.** `src/main/videoTapSlots.ts` gives each tap one of the engine's
   numbered slots, keeping the slot of a signal that is already playing.
4. **Send.** Once the engine has accepted the patch, `src/main/videoBridge.ts`
   sends the renderer the shaders with the id of their update, and how the engine
   mixes its tracks.
5. **Build and wait.** `VideoProgram.ts` builds a GPU pipeline for each pass, and
   `shaderGate.ts` holds them until the engine reports that update applied.
6. **Draw.** `VideoRenderer.ts` draws a frame on every display refresh, painted
   by `PicturePainter.ts`.

`src/shared/video/videoGraph.ts` defines the graph and its compiled passes.

## Video tracks

Tracks lie in line order, lower lines on top (`src/main/dsl/video/videoTracks.ts`).
Each is drawn into a layer of its own (`LayerTextures.ts`), its color scaled by its
alpha. `Compositor.ts` then places, colors and fades each layer and lays it over
those under it, the screen's over black, with a shader that is the same for every patch
(`compositorShader.ts`). Only a label shows a picture, a scope of `$v.scopeXY` too, so
everything on the screen has a name to mute. `$scopeXY`, `$v.out`, `$v.buffer`,
`$v.feedback`, and `.out()` and `.write()` on a picture are errors that say what to
write. The messages are `MISSING_MEMBERS` in `src/lang/videoErrors.ts`, for the editor
(`src/lang/missingMembers.ts`) and a run (`src/main/dsl/video/refuseMembers.ts`) alike.

The engine alone decides from the mutes and solos which tracks show
(`crates/modular/src/video_mixer.rs`). Its answer, the **mix**, belongs to one
update. A click or a fader can reach the playing patch and the waiting one, so the
renderer keeps the mix of each and applies it with that update's shaders
(`stripStates.ts`). Neither compiles anything. They come from the strips of the video
mixer (`src/renderer/components/VideoMixerPanel.tsx`), whose names and faders dim
while the engine hides their tracks. Main fades the finished screen, and its strip
comes last, under `VIDEO_MAIN_KEY`. [Pictures in the strips](#pictures-in-the-strips)
says how a strip gets its live picture.

The options of a picture's `.track()` (`src/main/dsl/video/videoTrackOptions.ts`)
are in no shader of the patch. Its blend and the numbers it sets, its **levels**, are in the
track's strip, so they arrive with the mix. A level that a slider or an audio signal
sets is a uniform instead: the compiled track names its slot (`signals`), and the mix
leaves the level out. Both are as the patch gives them, past the level's range too
(`VIDEO_LEVEL_RANGES` in `src/shared/video/videoMix.ts`). `stripStates.ts` holds
them in it for the compositor: a hue wraps round, and the others stop at the ends.

A number glides to its new value over 0.03 seconds (`levelGlides.ts`). The glide
belongs to the track's key, so it carries over an update. A move that a peer makes in
a session comes with a ramp of its own, long enough to last until the next. A signal
or a slider is read as it is, and showing, hiding and changing the blend are cuts.

A fader or knob whose level a signal or a slider sets takes no input and follows
the picture instead (`src/renderer/mixer/useVideoLevel.ts`). While one listens,
`mixerFrames.ts` gives it what every level plays at on each frame drawn. None is
drawn while the engine is stopped, so a control opened then gets the last one.

`x`, `y` and `zoom` place the finished picture as a frame. A smaller picture shows
the average of the texels under each pixel, so fine patterns turn gray and do not
flicker. Below a zoom of 1/32 a pixel reads only some of its texels, which limits
the cost. The edge of the picture can cover part of a pixel. Colors are averaged
scaled by their alpha, so a transparent texel never darkens an edge. `hue` and
`saturation` then change the color, with the WGSL that `.hue()` and `.saturate()` use
(`src/shared/video/colorWgsl.ts`). The blend works on each channel, and the track's
alpha times its opacity says how much of the result shows. It counts as far as there
is something under the track. Where a numbered picture is still empty, the track shows
as it is.

In another track's line, a track's name reads as its picture on this frame, after its
options and its mute but before its blend; the exceptions for loops are below. Its color is scaled by its alpha, which fades with
the opacity, so it gives the light that the track shows over black, and `.add(name)`
fades with the track as `.layer(name)` does. The
pass that reads it samples a texture, so an edit to one track leaves the shaders of
the others as they are. The texture holds what the screen would: channels clipped to
0..1, and nothing past the frame, where a read gives the color at the border. The
compositor makes it from the track's layer once the track is drawn, with the same
`track_picture` that the stack uses, and leaves it transparent for a track that is
muted or faded out. Another track's solo only hides the layer, so a soloed track
keeps the pictures it reads.

`src/main/dsl/video/trackOrder.ts` finds the order to draw in, each track after
those it reads, by name or through a group. A name can also be of the previous frame,
which the plan writes into the pass that reads it:

- **A track's own name** (`own`) is the picture that its pass drew, before its options
  and its mute, so a fader dims a trail as a whole and a muted trail goes on. The
  previews and `$v.toCV` calls of its line read the same.
- **In a loop of tracks that read each other**, a track reads those above it as they
  are on this frame, and what the names below it gave on the last one (`last`). The mix
  of a group is always of this frame, so a group counts as below the tracks in it. A
  loop of mixes alone is an error. A frame delay does not break a loop, since what it
  stores is read on this frame.

`FrameStore.ts` keeps both by the track's name, so a loop carries on through an
update. One that an update makes late, as when two lines of a loop change places, starts
from what its name gave on the last frame, or empty where nothing read it then. A frame
delay whose picture names a track of a loop is stored apart for each track of that loop
that reads it, starting from what the delay last held. Those outside the loop share
another store.

A track that is hidden or faded out is drawn only when something drawn reads its
name and the name gives a picture, or when it keeps something for the next frame: a
frame delay, its own picture, or a name that is read late. A muted track's name gives
nothing, so muting a track of a loop empties the loop.

## Groups

`$v.group()` gives a node that reads the **mix** of the tracks whose labels end in the
name of the group's track, as in `dot$shapes`. Its function runs at the call and gets
that node. The group is otherwise a track like any other, with options, a mute and a
name of its own. Every label has run before `VideoTracks.resolveGroups` finds the
group of each track, so a group can be on any line. A track in a group shows in the
picture that its outermost group plays into, and its strip says that number.

The compositor lays a mix as it lays a numbered picture, over nothing. Each group has a
stack number past those of the pictures (`groupStack` in `stripStates.ts`).
Each layer names the next one up that shows in its stack, so laying a stack costs only
its own tracks.
`GroupMixes.ts` lays each mix once a frame, just before the first pass that reads it. When
nothing drawn reads the mix of a track's group, the track is drawn only for its name or for
what it keeps for the next frame. The plan orders a group after its tracks, so nested groups finish on the same
frame.

## Numbered pictures and the main function

The number that ends a picture's label says which finished picture the track plays
into, as in `echo$1`. Picture 0, or no number, is the screen. The plan gives each
track its `picture`, and a solo closes only tracks of the same number.

`$v.src(n)` reads picture `n` as the previous frame finished it, so it never makes a
loop, and it is how several tracks build on one last frame. `$v.src(0)` is the screen
before the main function and the main fader. Reading a number that no track plays into
is an error, in the editor (`src/lang/pictureReads.ts`) and in a run alike. A muted
track still counts, as a click must not break the patch. So does one whose value cannot
be told where it is written, until the run knows whether it is a picture. With
`edge: 'repeat'` the frame is read through a sampler that blends across its border
(`src/main/dsl/video/modules/frameEdge.ts`), so that a loop can move by less than a
pixel a frame.

`$v.setEndOfChainCb` gives the **main function**, which takes the finished screen and
returns the picture to show, and `$v.setMainOpacity` sets the main fader after it
(`src/main/dsl/video/videoMain.ts`). The function is a pass of its own (`main` in the
plan), which reads the screen of this frame, and it runs once the rest of the patch
has. A number for the fader arrives with the mix, as a track's levels do, and a signal
or a slider is a uniform that `main` names.

`Compositor.ts` finishes every picture with one shader: it lays the tracks of one
number over one another and leaves out the rest. The screen starts from opaque black
(`GROUND` in `compositorShader.ts`), so the main function and `$v.src(0)` have no
transparent part. A numbered picture starts from nothing, so a track that shows it
lets what is under it through where no track of its number covers. Channels stay within
0..1, so a loop cannot run away.

A finished picture holds its color scaled by its alpha, and `$v.src` hands a numbered
one to the shader that way. What a loop takes in is then the light that the picture
shows over black:

- Fading a track dims the light of its loop as much as its alpha, all the way to 0.
- `.add` adds to the light that is there, and a color that has faded out cannot come
  back.
- Reading between pixels weighs each color by its alpha, so the edge of a shape stays
  clean however often a loop moves it.

The name of a track and the mix of a group give a color scaled by its alpha too. So do
`.mask()` and `.luma()`, unless `keepColor` is set and the color was not scaled before.
What they cut out is then black and adds nothing, and a soft edge blends into what is
under it without a dark rim, through a blur, a glow or a frame delay too.

`src/main/dsl/video/scaledColors.ts` finds every value drawn from any of these (`scaled`), and
those drawn from a numbered picture, or from a name that a loop of tracks reads
(`fading`), through a frame delay, a group or the name of a track as well. A loop can go
through anything the track depends on, such as a mask made of its alpha. A track outside
the loop that reads the same name is `fading` only when the picture it names is. The
compiler treats these differently:

- A layer or a frame delay stores them without scaling them again
  (`src/main/dsl/video/storedColor.ts`).
- What adds colors up or picks between them (`combines` in
  `src/main/dsl/video/modules/types.ts`), moves or blurs them takes them as they are, and
  `.layer` lays them without scaling them again. At a soft edge it clips the color of a
  mask as the picture of a track does (`video_clip`). A half-transparent color that is
  combined with a mask is scaled first, so it shows there as it does alone; combined with
  a numbered picture it adds its whole light.
- Any other module gets the color with its alpha taken out, and what it makes is scaled
  again (`src/main/dsl/video/modules/scaled.ts`). So `.invert` or `.posterize` does the
  same at a soft edge as within the shape, and a mask cannot leave light where it takes
  the alpha.
- A module that darkens (`fades`) also takes away as much alpha as light from a `fading`
  color, black included, so a trail ends in nothing, not in black. A shape from a mask
  keeps its alpha: `disc.mask(shape).mult(0.5)` is a half-bright disc that still covers.
  So does the mix of a group, unless a track in it shows a numbered
  picture or builds on its own last frame.
  Only the halo of `.bloom` covers less as it is dimmed, whatever it is drawn from
  (`fadesAs`). What only changes a color, such as `.hue`, leaves the alpha.

Only what a pass reads takes a texture. A picture that `$v.src` reads is kept in
`FrameStore.ts` under its number, so its loop carries on through an update that adds,
removes or moves tracks. A track is not drawn for a number that nothing reads. The
screen is stacked straight onto the canvas, unless `$v.src(0)` or the main function
reads it. The main fader comes in as the canvas is drawn, so nothing reads a picture
that it has faded.

## Pictures in the strips

A strip of the video mixer shows its track's own picture: placed and colored, over
black, before its fader, mute and blend. A group's strip shows what the group makes of
its mix.

A strip on view (`src/renderer/components/StripPicture.tsx`) listens for its track's key
on `stripPictures.ts`. On every other frame the painter also draws those tracks, hidden
ones too, with whatever they read. The compositor then shrinks each into a cell of one
canvas (`StripSheet.ts`), with the same `track_picture` as the stack, and each strip
copies its cell out before the frame's task ends. Nothing is read back from the GPU.
With no strip on view there is no canvas, and hidden tracks are left alone.

This changes nothing else on the screen. A hidden track is laid into no picture and no
group, and one that stores a frame delay is drawn on every frame anyway.

While the engine is stopped, a strip that comes into view gets one picture, from the
layers that the last frames left. A track they did not draw is black, and so is one whose
pass WebGPU rejected.

## From graph to shader

Every video signal is a color with an alpha at each pixel. The color is not scaled by
the alpha, except in what is drawn from a numbered picture, a group, the name of a track
or a mask. An input that wants a number takes the color's brightness. Each kind of node
is defined in `src/main/dsl/video/modules/`: its inputs, and the WGSL for its value.

Most nodes become one line, computed once per pixel and shared by whatever reads
it. A blur or a warp reads its input at other coordinates, so that input also
becomes a function that runs again for each sample taken. Nesting multiplies the
cost, so the compiler counts evaluations and refuses a pass that is too
expensive.

A pass lists its nodes in the order its own picture reads them, and its shader
numbers its nodes, textures and uniform slots for itself, by first use. So the text
depends on that pass alone, but for the rows of the audio history, which are numbered
over the patch. `PipelineCache.ts` keeps the live pipelines by that text: after an
edit, only the passes it changed compile.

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
them. Those of the main function are named by `VIDEO_MAIN_KEY`. The first new frame
waits until every signal it reads has samples.

## Controls

A slider or button read directly by a `$v` call, an option of a track or the main
fader has its own uniform slot, with no tap. A move goes to main, which sets the engine and sends the renderer the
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
and for `$v.video` nothing corrects drift between the two. A patch that must follow the picture
reads `_playhead`, which the renderer sends to the engine each frame it draws.

A playlist (`$v.videoPlaylist`) is one source with several files.
`PlaylistClips.ts` holds two elements, the file that shows and the next one,
already loading, and moves on when the first ends. The sound of a playlist that is
drawn follows it: `VideoRenderer.ts` reports which file shows and where in it, at each
change of file and four times a second, and main writes that to the sound's
`_mediaAudio`. The sound moves only when it is more than a twentieth of a second out,
and waits in silence at the end of a file for the picture to go on. With no report for
a second, as when the window is hidden, it plays on by itself. Both start over when
the list changes.

## Drawing a frame

Each frame, `VideoRenderer.ts` moves the cursor, then the painter draws the
scopes, the tracks with what their names read and the mixes of the groups, the finished
pictures, the main function, the screen, the pictures in the strips, the remaining frame
delays and any previews. While the engine is stopped the picture holds still.

- **Frame delays** hold the previous frames of `$v.frameDelay`, one each.
  `FrameStore.ts` keeps two textures for each, as for each picture
  that `$v.src` reads and each track that is read a frame late. It reads one, writes the other, and swaps them. The first pass
  that reads a delay stores it, the tracks before the rest. Every pass reads the
  previous frame, whatever order they draw in.
- **Resizing** redraws the frame delays, the other kept pictures and the scopes' trails
  at the new size, so they carry on.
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

The scopes, piano rolls, `$v.preview` pictures, EQ panels and keyframe editors show
between the lines there too, as pictures without their controls. Each comes from an
`InlineBlockSource` (`src/renderer/performance/inlineBlocks.ts`):
`src/renderer/performance/scopeBlocks.ts` for the scopes and rolls,
`src/renderer/performance/previewBlocks.ts` for the previews, and the panels' own
controllers. A picture shares its drawing with the editor's canvas and writes out
what the editor's controls show, such as a scope's timebase or an EQ section's gain,
so a new control needs its value added there. The window follows the buffer that
plays, which the editor may not be showing, so while it shows code it asks its
sources to keep reading the engine. `src/renderer/performance/codeRows.ts` places
the lines and the pictures.

## Syphon

On macOS, Syphon shares live pictures between apps. `src/main/syphon/SyphonBridge.ts`
starts a helper program (`native/syphon-bridge/`) that captures a whole window,
code included, and publishes it. It can publish the editor or the Performance
Window. It needs macOS 14 or later and the Screen Recording permission. The
bridge restarts a helper that crashes, up to a limit.

## When something fails

| Failure                                        | Result                                                                                                                                                                                                  |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The graph cannot compile, or asks for too much | The run is refused; sound and picture carry on                                                                                                                                                          |
| WebGPU rejects a pass                          | The sound updates and the error shows; the other tracks and previews draw without it, and its name and any frame delay it was to store read as transparent                                              |
| WebGPU rejects the main function               | The error shows, and the screen shows as the function would have been given it, at the main opacity                                                                                                     |
| The GPU runs out of memory                     | The error says to use fewer tracks or a smaller Performance Window, and `src/renderer/app/video/VideoBackdrop.tsx` draws nothing, and clears that window, until the shader or the window's size changes |
| A file, camera or screen will not open         | The error shows and the rest of the picture draws                                                                                                                                                       |
| The GPU device is lost                         | `src/renderer/app/video/VideoBackdrop.tsx` makes a new renderer from the latest shader; loops and frame delays start empty                                                                              |

## Rules

- **A shader draws only with the patch it was compiled with.** In another
  patch its slots carry other signals.
- **Show a track only as the engine says.** Only the engine knows which clicks
  each update has taken.
- **Take a track's picture from `track_picture`.** The stack, the track's name and its
  strip must show it at the same place and in the same colors.
- **Values sent back to the engine carry their update id.** Main drops those
  from a shader that is not live, or they would land on the next patch's module
  of the same id.
- **Say so when a module darkens or combines colors.** Without `fades` a loop through
  it leaves black behind, and without `combines` the light of a numbered or masked
  picture does not add up as it shows.
- **Read all signals at the shared cursor.** Newest samples come in bursts, and
  an XY scope needs both its signals at the same moment.
- **Change bindings in `src/shared/video/uniformLayout.ts`.** The compiler and
  the renderer both number a pass's resources from it; they must agree.
- **Keep the tap limits equal in TypeScript and Rust.** Both
  `src/shared/video/videoGraph.ts` and
  `crates/modular_mod_utilities/src/video_tap.rs` state them.
- **Count every texture.** The frame delays, history, media, scopes, tracks, group
  mixes and finished pictures a pass reads share one WebGPU limit.
  `src/main/dsl/video/videoLimits.ts` checks each pass, for a clear error.
- **Change `generation` whenever a texture is replaced.** A pass's links to its
  textures are rebuilt only when that number changes.
