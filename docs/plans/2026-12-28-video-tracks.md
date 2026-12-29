# Video tracks and the video mixer

A labelled picture is a video track, and video tracks have a mixer panel of
their own.

```js
back: $v.osc(10, $v.time).hsv();
trail$1: $v.src(1).scale(1.01).mult(0.96).add($v.shape(0.1));
glow: $v.src(1).hue(0.2);
shape: $v.polygon(5)
    .tint(0.6)
    .track({ opacity: 0.8, blend: 'add', zoom: 0.5, x: 0.2 });

$v.setMainOpacity(0.9);
$v.setEndOfChainCb((mix) => mix.bloom().vignette());
```

## Decided with the owner

1. **Layers.** Tracks stack in line order, lower lines on top, each covering
   what is under it by its alpha. The screen stands over opaque black. Each
   track may choose another blend.
2. **No `.out()`.** `.out()` and `$v.out(...)` are removed; a leftover one is an
   error that says what to write. The global `$scopeXY` is removed too:
   `$v.scopeXY(...)` gives the picture to label.
3. **Numbered pictures replace buffers.** `name$1` plays a track into picture 1
   and not on screen, as `bass$2` plays on channel 2. No number means 0, the
   screen. Tracks with the same number layer together in line order. Pictures 1
   to 15 are transparent where no track covers them, so a track that shows
   `$v.src(1)` lets what is under it through there.
   `$v.src(1)` reads what picture 1 held on the previous frame, so a track can
   feed itself or others. `$v.src(0)` reads the last mix of the screen's
   tracks, before the main function and the main fader. `$v.buffer` and
   `$v.feedback` are removed, with errors that say what to write;
   `$v.frameDelay` stays. There are no video buses.
4. **Each track is drawn to its own texture**, then composited. Limits (frame
   buffers, sampled textures, evaluations per pixel) apply to each track.
5. **Solo is separate** for sound and picture.
6. **The panel** has its own button on the bottom bar, one panel open at a time.
7. **`opacity`** runs from 0 to 1, default 1.
8. **A strip** has an opacity fader, mute, solo, a blend menu, a live picture
   that keeps moving while the track is muted, and five knobs: `x`, `y`,
   `zoom`, `hue`, `saturation`. As the panel gets lower the knobs hide first, then
   the picture, then the blend menu. Main has only its fader.
9. **Framed.** `x`, `y` and `zoom` place the finished full-screen picture of the
   track; the tracks under it show around it.
10. **Blends:** normal, add, screen, multiply, difference, lighten, darken,
    overlay, soft light, hard light, color dodge, color burn.
11. **Main:** a strip with a fader, `$v.setMainOpacity(n)`, and
    `$v.setEndOfChainCb((mix) => ...)`, which processes the finished mix.
12. **A track's name** reads as its picture after its knobs, fader and mute.
13. **Groups.** `name$group` plays a picture into the track
    `group: $v.group((mix) => ...)`, as `name$group` does for sound. The group's
    tracks are laid over one another in line order, over nothing, and the
    function processes that mix as one picture, which shows at the group's own
    line. Groups nest, and a group can play into a numbered picture. Its tracks
    stand beside it in the mixer, which can fold them away.

## Defaults taken

- The value decides the kind. All tracks share one set of names. `_`, `S_` and
  `S__` mean what they mean for sound.
- The numeric options take a number or an audio signal; a signal locks the
  control, which follows it. A video signal is an error that suggests
  `.mask(...)`. `blend` is a string.
- Mixed kinds are errors in the editor and at run: `gain`, `pan`, `spread` or
  `sends` on video, the video options on sound, a video track in an audio group
  or bus, a sound in a video group.
- A clip's sound stays a track of its own: `soundtrack: clip.audio`.
- Muting or fading a track mutes or fades it in the picture it plays into, so a
  loop through `$v.src` empties while its track is muted. `$v.frameDelay`,
  `toCV`, previews and clips keep running.
- A solo hides the other tracks of the same number only, so soloing a shown
  track keeps the pictures it reads, and soloing a numbered track shows it
  through whatever reads it. A solo in a group also hides the group's other
  tracks. It does not open a muted group, and a group's name stays full while a
  solo elsewhere hides the group.
- `$v.src` takes a whole number written in the code. Reading a number no track
  plays into is an error. Numbers run from 0 to 15, and only those used take
  memory. `$v.src(n, { edge })` keeps `'clamp'` (default), `'repeat'` and
  `'mirror'`; zoom, turn and shift are chained (`.scale`, `.rotate`, `.scroll`).
- Pictures hold each channel clipped to 0..1, so a loop cannot run away.
- A soft edge made with `.mask()` or `.luma()` blends into what is under it without
  a dark rim. The color is scaled by its alpha, as a numbered picture's is, and
  `keepColor` stays.
- `name$1m` is an error on a video track. So is `name$group` when the group is
  one of sounds.
- Darkening a group's mix leaves what it covers, as on a plain picture. Only the
  last frame of a numbered picture, or of a track that builds on itself, gets more
  transparent, also inside a group.
- Tracks can read each other in any order. In its own line, a track's name is its
  picture on the last frame, before its knobs, fader and mute, so a muted trail goes
  on. In a loop of several tracks, a track reads those above it on this frame and
  those below it on the last one. A group counts as below its tracks.
- Rust decides mute and solo, in a pool for video. The picture changes on the
  same update as the sound.
- A picture belongs to its number and survives an update that adds, removes or
  reorders tracks. A `$v.frameDelay` belongs to its track in the same way.
- Strips stand in line order, a group's tracks beside it, and a numbered track's strip shows its number. Dragging them to reorder is not included.
- While stopped the picture stays frozen.
- The Performance Window and Syphon show the finished mix.
- Sessions, history, undo, remote locks and live drags work as for sound tracks.
- A live picture is the track after its place, zoom and colors, before its fader,
  mute and blend, over black. A group's is its processed mix. They are drawn on
  every second frame, only for the strips in view, and change nothing else on the
  screen. While stopped, a strip that comes into view gets the last picture.
- The guide has a chapter on video, `src/renderer/docs/guide/video.mdx`. What both
  mixers share is in the chapter on mixing.
