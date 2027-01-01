# Changelog

## v0.12.0 — January 1, 2027

### Breaking

- Modules and `$buffer` no longer take an `id`, and a name made with `:=` can only be used in the track or `const` line that makes it. Give a value that several tracks use a `const` line of its own:
  
  ```js
  // before
  const osc = $saw('c2', { id: 'bassOsc' })
  bass: $saw(seq := $`c2 e2`).amp($perc(seq))
  lead: $sine(seq)
  
  // after
  const osc = $saw('c2')
  const seq = $`c2 e2`
  bass: $saw(seq).amp($perc(seq))
  lead: $sine(seq)
  ```
- The experimental `.sl2` format is gone, because `.sl` patches can do almost everything it could. Rename each `.sl2` file to `.sl`, and write any `{ ... }` block as ordinary lines:
  
  ```js
  // before, in song.sl2
  bass: {
    const seq = $`c2 e2`
    $saw(seq).amp($perc(seq))
  }
  
  // after, in song.sl
  const seq = $`c2 e2`
  bass: $saw(seq).amp($perc(seq))
  ```
- `$arp`'s `_gate` now restarts each time `index` moves to another note. A pattern played as the `index` restarts it on repeated steps too and brings its rests, so an envelope on `arp._gate` plays every step. While a step rests the pitch holds. The new `indexGate` option takes any other gate for the steps. For a gate that stays high while any note is held, take it from an `$arp` whose `index` never moves:
  
  ```js
  // before
  const midi = $midiCV({ lanes: 4 })
  const arp = $arp(midi, $`0 1 2 1`)
  keys: $saw(arp).amp($adsr(arp._gate))
  
  // after
  const midi = $midiCV({ lanes: 4 })
  const arp = $arp(midi, $`0 1 2 1`, { indexGate: undefined })
  keys: $saw(arp).amp($adsr($arp(midi, 0)._gate))
  ```
- `.fast`, `.slow`, `.beat` and `.glide` read only numbers. A note name, an Hz value or `x` in one of their patterns, which was turned into a number such as 60 for `c4`, is an error. Write the number:
  
  ```js
  // before
  melody: $`c4 e4`.glide('x 0.25').saw()
  
  // after
  melody: $`c4 e4`.glide('0 0.25').saw()
  ```
- Steps of a `.struct` rhythm that start together play one note, as long as the shortest of them, where each used to play its own. To keep the doubled notes, double the note:
  
  ```js
  // before
  bass: $`c2`.struct('x*2, x*2').saw()
  
  // after
  bass: $`c2,c2`.struct('x*2').saw()
  ```
- `$cycle` plays every note of a pattern whose speed or section changes while a note is held, giving the overlapping notes a voice each. It used to drop the notes that came in while one was held. To keep those patterns on one voice, set `lanes`:
  
  ```js
  // before
  lead: $`c4 e4 g4`.fast('1 2').saw()
  
  // after
  lead: $`c4 e4 g4`.fast('1 2').lanes(1).saw()
  ```
- A label shows a picture, so `.out()` on a picture and `$v.out` are gone. Put a name and a colon in front of the picture:
  
  ```js
  // before
  $v.osc(10).hsv().out()
  
  // after
  back: $v.osc(10).hsv()
  ```
- `$scopeXY` is gone, and only `$v.scopeXY` remains. It gives a picture that you label to show, as any other:
  
  ```js
  // before
  $scopeXY($stereo($sine('c3'), $sine('g3')))
  
  // after
  beam: $v.scopeXY($stereo($sine('c3'), $sine('g3')))
  ```
- `$v.feedback` and `$v.buffer` are gone. In its own line, the name of a labelled picture is its last frame. Chain `.scale`, `.rotate` and `.scroll` in place of `zoom`, `rotate`, `shiftX` and `shiftY`:
  
  ```js
  // before
  $v.feedback((prev) => prev.mult(0.95).add($v.shape(0.1)), { zoom: 1.03 }).out()
  
  // after
  trail: trail.scale(1.03).mult(0.95).add($v.shape(0.1))
  ```
  
  For a `$v.buffer`, or an `edge`, end a label in `$1` to keep its picture for the next frame, and read it with `$v.src(1)`, as in `$v.src(1, { edge: 'repeat' })`:
  
  ```js
  // before
  const trail = $v.buffer()
  $v.osc(8).mult(0.04).add(trail.read({ zoom: 1.01 }).mult(0.96)).write(trail).out()
  
  // after
  trail$1: $v.osc(8).mult(0.04).add($v.src(1).scale(1.01).mult(0.96))
  show: $v.src(1)
  ```
- A soft edge made with `.mask()` or `.luma()` blends into the picture under it without a dark rim, so it looks brighter, and so do a blur and a glow of a cut-out shape. `$v.toCV` reads the brighter edge.
  
  What is cut out stays black: `.invert()` or `.brightness()` after the mask changes only the shape. A half-transparent color added to the shape adds only the light it shows. `{ keepColor: true }` keeps the color only if every mask before it has it too.
  
  To darken a soft edge again, multiply the shape by its own alpha:
  
  ```js
  // before
  $v.osc(8).hsv().layer($v.hsv(0.6).mask($v.shape(0.3, 0.3))).out()
  
  // after
  const cut = $v.hsv(0.6).mask($v.shape(0.3, 0.3))
  back: $v.osc(8).hsv().layer(cut.mult(cut.a))
  ```
- `$v.toCV`, `$v.preview` and their chained forms are errors in the function given to `$setEndOfChainCb`, where they did nothing. So is reading a video's `_playhead` there, unless you read it earlier too: it stood still. Write them before it:
  
  ```js
  // before
  $setEndOfChainCb((mix) => mix.amp($v.shape(0.3).toCV().range(0, 5)))
  
  // after
  const level = $v.shape(0.3).toCV().range(0, 5)
  $setEndOfChainCb((mix) => mix.amp(level))
  ```

### New

- Drag a file or folder in the explorer onto another folder to move it, or right-click a folder to rename it, and the open editors follow. The workspace tree also moves with the arrow keys, and Enter opens the selected file.
- In a session, everyone can work on the same patch at once without holding each other up. An update plays only your own edits, so someone else's half-written line never stops it, and a mistake in your edits stops only your update and shows only to you. If your edits use something new that someone else has not played yet, such as a `const` or a track, Shoreline tells you and offers to play it along with yours. Moving a slider or fader, or formatting the patch, never makes someone else's edit yours.
- In a session, edits that are not playing yet are outlined: yours in blue, like your cursor, and everyone else's in orange. The others' names and cursors have colors of their own. Point at one to see the parameter it changes and whose it is. An edit belongs to whoever touched it last, moving it included, until it is as it plays again. A new track or module belongs as a whole to whoever last changed anything in it, until it plays. In a module that is playing, options belong to whoever wrote each one: when two of you add some, either can update first, and the braces and commas follow. Spacing, formatting and moving a control never change whose code it is. If you undo adding options while someone else's are among them, theirs stay, with the braces. Code you add right beside someone else's leaves theirs alone. Undoing a change to someone else's edit, or deleting what you added to it, gives it back to them, or leaves it with whoever has changed it since. Undoing a deletion gives everyone back what was theirs in it, and undoing a move leaves the code where it is if someone has changed it there. If someone leaves, their edits turn mauve and wait for them to come back, or for someone else to change them. In a session or alone, the code that is still playing shows faintly at the end of each edit's outline, or crossed out if it was deleted. A deleted track is crossed out on the line it was on. To see only the outlines, turn off **Show Playing Code Beside Edits** in the Editor settings; pointing at an outline still shows what is playing.
- When an update lands, the tracks it changed light up for a moment in the editor.
- Everyone in a session sees the same open tabs, including untitled ones. Opening or closing a tab does it for everyone.
- Set the groove, velocity and number of voices right on a pattern, as in `` $`c2*8`.groove(0.02).lanes(2) ``, without a separate `$cycle`.
- The Control panel groups sliders and buttons by the track or `const` they are written in, and long patches can be folded in the editor.
- Every patch in your workspace folder keeps a history of every sound it played, and so does an untitled buffer until you close it without saving. In the new History tab, click any point to compare it with your buffer, or **Restore** it to branch from there. Saving stars the last update, and you can star and label any point yourself.
- `.struct`, `.fast`, `.slow`, `.beat`, `.glide` and `.trans` take a pattern as well as a string, so you can name a rhythm, share it and shape it before using it: `` const rhythm = $`x ~ x x`.fast(2) `` then `` $`c2`.struct(rhythm) ``. `.struct` also takes the rhythm of a melody, a kit or one of its hits: `` $`c2`.struct(drums.k.bd) `` plays with the kick.
- A kit's hit is a pattern of its own: `drums.k.sd.fast(2)` doubles just the snare, and `drums.k.sd` still plays the snare as before.
- `.shift` moves each note of a pattern by volts, where 1 is an octave: `` $`c2 e2 g2`.shift("<0 1>") `` goes up an octave every other cycle, and `.shift(-1)` goes down one. It takes a number, a string or a pattern, lines up like `.trans` (`.shift.squeeze`, `.shift.out`, ...), and gives back a pattern, so `.fast` and `.struct` still work after it.
- Label a picture to show it, as you label a sound: `back: $v.osc(10).hsv()`. You can label several, and each covers the ones on the lines above it, except where it is transparent. Put `_` in front of a label to hide its picture and `S_` to show it without the others. The guide has a new Video chapter.
- A labelled picture's name is that picture, so any other track can build on it: `glow: back.blur().hue(0.2)`. While the track is muted, its name gives nothing. In its own line, the name is the picture one frame ago, so a track can build on itself: `trail: trail.scale(1.03).mult(0.95).layer($v.hsv(0.6).mask($v.shape(0.1)))` makes a trail that fades out to nothing. Two tracks can read each other too.
- Group pictures to work on them as one: end their labels in `$shapes`, as in `dot$shapes: $v.hsv(0.6).mask($v.shape(0.1))`, and process them with `shapes: $v.group((mix) => mix.bloom())`. Groups can go inside groups.
- End a labelled picture with `.track({ ... })` to set how it mixes with the pictures under it: `opacity`, one of 12 `blend` modes such as `'add'` or `'multiply'`, its place with `x`, `y` and `zoom`, and its `hue` and `saturation`. Each but `blend` can follow a slider or an audio signal, as in `shape: $v.polygon(5).track({ blend: 'screen', zoom: $sine('0.2hz').range(0.5, 1) })`.
- End a picture's label in `$` and a number from 1 to 15 to draw it off the screen, and read its last frame in any track with `$v.src(1)`. Tracks of one number share its picture, so several can leave one trail: `trail$1: $v.src(1).scale(1.03).mult(0.95)` and `dot$1: $v.hsv(0.6).mask($v.shape(0.1))`, shown by `show: $v.src(1)`. The trail fades out to nothing, so the pictures on the lines above `show` come through. `$v.src(0)` reads the last frame of the screen.
- Work on the whole picture at once: `$v.setEndOfChainCb((mix) => mix.pixelate(40, 40))` processes everything on screen, and `$v.setMainOpacity(0.5)` fades it to black, by a number, a slider or an audio signal.
- The Video Mixer has a strip for each labelled picture, with its live picture, a fader, knobs, a blend menu, and buttons that hide it or show it alone, and **Main** fades the whole screen. Open it on the bar at the bottom of the window or with Cmd+Shift+B (Ctrl+Shift+B on Windows and Linux); each move shows at once and is written in your code, as in the audio mixer.
- The Performance Window shows the scopes, piano rolls, video previews, EQs and keyframes in your code, moving as you play, with their values written beside them in place of the controls.
- Tap tempo: press Control+Shift+T on the beat, or click the tempo at the top of the window. From the second tap on, the patch plays at the tempo you tap, without an update, and `$setTempo` is changed or added in your code. In a session, everyone follows it. To pick another shortcut, give `shoreline.tapTempo` one in `keybindings.json`.
- `$sampler`, `$grains`, `$granularSampler`, `$convolve`, `$wavetable` and `$wavMeta` read AIFF, FLAC, MP3, Ogg Vorbis and Opus files as well as WAV, so long samples can take far less disk space: `$sampler('/wavs/ocean.mp3', 5)`.
- Press Ctrl+Shift+F to make the Performance Window fullscreen on the display it is on, and again to leave fullscreen. If the window is closed, it opens fullscreen, on a second display when one is connected.

### Improved

- Right-clicking an audio, SVG or SysEx file in the explorer offers Rename, Delete and Reveal in Finder/Explorer, like a patch file.
- When a patch takes a moment to start, the header says what it is waiting for, such as "Loading samples… 3/5" or "Waiting for peers…".
- A patch with a `$v.video` starts sooner when it doesn't use the video's sound.
- Everyone in a session needs this version of Shoreline. It can't join, or be joined by, an earlier one.
- The **Update Patch** button waits for the next bar, like its shortcut. Click it again to update right away.
- The whole interface has a softer, calmer look: muted chalk colors on dark grounds, rounded corners, and the same text sizes, buttons and dialogs everywhere, with no text smaller than 11px. Quiet labels are easier to read, and menus in Settings and on scopes match the rest of the app.
- In a session, guests can edit and play the host's patches but no longer save, rename, move or delete the host's files. Guests can still start untitled patches, and when one closes a tab with unsaved edits, the host is asked whether to save them, drop them or keep it open.
- The explorer lists empty folders.
- Your cursor and selection in the editor are blue.
- The audio mixer's faders and knobs work from the keyboard. Press Tab to reach one, then use the arrow keys for small steps, Page Up and Page Down for larger ones, and Home and End for its limits. Holding a key down is one undo step, and undo works right after you drag or reset a control too.
- Video loops, frame delays and XY scope trails keep their picture when you resize the editor or open a panel, instead of starting again from black.
- The Mixer panel is called **Audio Mixer**, so you can tell it from the Video Mixer. Its shortcut is the same.
- Frame delays and XY scope trails keep their picture when you add or reorder other video code. Each picture you label can hold back seven frames with `$v.frameDelay`, where the whole patch had seven, and delays that nothing shows no longer count.
- A guest who loses the connection to a session rejoins by itself. Meanwhile their patch plays on and they can keep typing, and their edits reach everyone once they are back.
- In a session, an update whose samples are still downloading to others no longer holds up everyone else's updates. Theirs go first, and it plays once the samples are there.
- In a session, a computer that has frozen holds up an update for about 10 seconds, where it could take over a minute.
- `.pianoroll()` and `.scope()` on a pattern give back the pattern, so you can keep shaping it: `` $`c3 e3 g3`.pianoroll().fast(2) `` works, and so does passing it to `.struct`. They draw the pattern as it is at the call, and a kit still has its hits on `.k`. A kit's scope shows its triggers, since a kit has no pitch to draw.
- Over a video, the editor puts the same backing behind scopes, piano rolls, EQs and keyframes as behind your code, so all of them are readable and **Code Backing Over Video** sets them together.

### Fixed

- In a session, everyone hears and sees a slider, audio mixer fader, EQ band or keyframe move as you drag it, and hears mutes, solos and buttons as you press them. If someone leaves while holding a `$btn`, it is released for everyone.
- Starting a session no longer interrupts the patch that is playing, and a guest who joins hears it from the same bar once its samples have loaded.
- In a session, renaming a file or saving an untitled one while someone types no longer cuts their edits off from everyone else.
- In a session, an update plays the patch as it was when you pressed Update, even if someone types while its samples load. Pressing Update again picks up a sample download where it was.
- While a patch from another file waits for its bar, moving a control or fader, or clicking mute or solo, changes only the patch you are hearing, not a control or track of the same name in the waiting one. So does a drag you are still making when that patch takes over.
- Reloading the window while a patch plays keeps its audio mixer, scopes and controls working, and in a session you still hear what the others do to the mix.
- On Windows, a patch saved to a file shows its scopes, video previews, and EQ and keyframe panels in the code when you run it.
- In a session, `$setTempo` and `$setTimeSignature` follow a variable or a calculation, such as `$setTempo(bpm)`. The session played those patches at 120 BPM in 4/4.
- On a Mac, Shoreline asks to use your local network when you host or join a session, so it connects between computers on the same Wi-Fi instead of timing out. Click Allow on each Mac the first time.
- The lane tabs under an `$eq` graph line up with the rest of its toolbar again.
- In a narrow editor, scopes hide their readouts so the waveforms stay visible, and keep their ROLL/TRIG button.
- Moving a fader, pan or send, or clicking mute or solo, updates the code of the patch that is playing even while the editor shows another file.
- `$clock._beatTrigger` and `$clock._ppqTrigger` fire exactly as a pattern's step starts. At many tempos they came a hair early, so a module sampling a pattern on the beat, such as `$sah` or `$arp` with a `trigger`, could catch the step before.
- `$arp` with a `trigger` plays a pattern's notes when they start with the trigger, as in `$arp($`<c3:m7 f3:M7>`, order, { trigger: $clock._beatTrigger })`. It could stay silent or play the chord before.
- In a session, choosing Don't Save as you close a tab drops its unsaved edits. Before, they came back when the file was opened again.
- In a session, reopening a closed file shows what is on the host's disk, including changes another program made while it was closed.
- When your audio input is unplugged, Audio settings keeps showing it by name as not connected. It showed None, as if you had never picked one.
- Closing the release notes or restarting audio after a crash puts you back in the editor, so you can keep typing without clicking into it.
- After you pick from a scope's menu with the mouse, typing goes to your code instead of changing the scope.
- When a file can't be saved as you close its tab, an error says why. Before, the tab stayed open without a word.
- With Ableton Link on, `$clock._barTrigger` fires on the first bar when you press Play. It stayed silent until the second.
- In a session, switching to another patch while one plays starts `$clock`'s triggers, `$drumMap` and `$clockDivider` from the first beat, as it does on your own. After Update Patch (Next Beat) they could stay silent until the next beat or bar.
- In a session, what you type while a shared file is still opening is kept.
- Renaming a file keeps its undo history, and renaming the patch that is playing keeps its scopes and mixer working. In a session, the mixer also keeps writing to a patch that you rename, move or save after stopping it.
- Renaming a file or folder in the explorer shows the new name at once, without the old one flashing back.
- After a patch is stopped for running too long, the next patches you run light up their notes, place their scopes and name the lines of their errors correctly, without restarting the app.
- Video files play again when you start the engine with a patch that has no video and then add one. They could stay on a still frame until you stopped and started again.
- A `$setEndOfChainCb` whose function never finishes stops with an error, as the rest of a patch does. It could freeze the app.
- Moving a control of the audio mixer writes its value in your code after you take out a `.track(...)` by hand, without waiting for an update. Resetting one on a track that spreads its options, as in `.track({ ...quiet, gain: 3 })`, writes the normal value, so it no longer jumps to the one in `quiet`.
- In a live session, switching to another song on the bar no longer risks starting it with the slider and module settings of the song before it. That could happen when another update landed at the same moment.
- After you close an untitled patch you played, moving **Main** in the audio mixer no longer writes `$setMainGain(...)` into the next untitled patch you open. When you close a file you played and open it again, moving **Main** while you see the file writes to it again.
- In a session, someone else's update no longer moves one that waits for the next bar. It lands with the waiting one, or after it if there is too little time left before the bar.
- In a session, **Cancel Queued Update** cancels the waiting update for everyone. It used to cancel it only on your own computer, which left you hearing a different patch from the others.
- The editor completes and accepts `$wavMeta(...).channels`, the number of channels in the file.
- Renaming several tracks at once, or renaming one while you add, delete or reorder others, keeps their envelopes, filters and reverb tails on Update.
- The steps a pattern is playing stay highlighted in the right place when anyone formats or edits the patch, alone or in a session, even while an update waits for its bar. A step you change stops lighting up until you press Update or undo the change.
- A pattern step that starts with a value, such as `${root}4`, lights up as it plays.
- `.scope()` on a kit played through a `$cycle` of its own keeps its hits on `.k`: with `` const drums = $`bd sd`.kit().cycle().scope() ``, `drums.k.bd` plays the kick, where the patch used to stop with an error.
- Choosing Don't Save and then cancelling the folder picker keeps your open files and their unsaved edits. Before, the edits were lost although the workspace stayed open.
- `$math` no longer risks audio dropouts when its expression calls `vToHz` or `hzToV`, or uses a name it does not know.
- Moving a control or fader, or clicking mute or solo, no longer risks an audio dropout in patches of certain sizes.

## v0.11.2 — December 21, 2026

### New

- Shoreline Canary: a separate app with new features before they are released. It installs beside Shoreline, keeps its own settings, and updates itself. Download it from the newest canary on the GitHub Releases page.

### Improved

- Shoreline now uses Modular Dark across the editor, panels, scopes, and Performance Window; the editor and Performance Window theme pickers have been removed.

### Fixed

- Joining a session works when the host's workspace holds thousands of files, and a guest whose first connection attempt drops keeps trying until the host answers. Everyone in the session needs this version.

## v0.11.1 — December 17, 2026

### New

- Multiplayer live sessions: click Live in the top bar to host your workspace with a shareable room code or join a friend's session. Everyone edits the same files together with shared cursors, streamed samples, and a synced transport and bar clock so patch updates land in time.
- Experimental `.sl2` patch format: patches saved with `.sl2` add anonymous `{ ... }` block expressions, automatic control groups per top-level binding (with `// @collapsed` state), binding-scoped module and pattern IDs, and direct `.groove()`, `.velocity()`, and `.lanes()` pattern methods in place of `$cycle` and `.cycle()`. Existing `.sl` patches work unchanged.

## v0.11.0 — December 11, 2026

### Breaking

- `.scale(...)` takes chords as `c:M7` and scales as `c(major)`, as `$saw('c3:M7')` does. `c[…]` chords and the bare `'chromatic'` are gone, and so are chords of your own intervals (`c[0 7 16]`) and Pythagorean chords:
  
  ```js
  // before
  $`0 1 2 3`.scale('c[maj7 inv1]')
  $`0 1 2 3`.scale('c[just maj]')
  $`0 1 2 3`.scale('chromatic')
  // after
  $`0 1 2 3`.scale('c:M7^1')
  $`0 1 2 3`.scale('c:M%')
  $`0 1 2 3`.scale('c(chromatic)')
  ```

### Fixed

- A slider, knob, button, mute, solo, EQ band or keyframe you move while a patch update is still compiling or waiting for its bar keeps its new value once the update plays, and the mixer, EQ and keyframes panels show it. Moving one EQ band or keyframe no longer undoes the update's changes to the other bands or keyframes, or to the cables patched into the module.

## v0.10.0 — December 10, 2026

### Breaking

- `$inversion` with its notes from `$midiCV` or a pattern, and `$quantizer` with its `scale` from one, now use only the held notes. Pass `gate: undefined` to use every note:
  
  ```js
  // before
  $quantizer(lfo, midi)
  // after, same sound
  $quantizer(lfo, midi, { gate: undefined })
  ```

### New

- A keyboard button in the top bar turns your computer keyboard into a MIDI keyboard, heard by `$midiCV` as the `Computer Keyboard` device.
- Note velocity in mini-notation, 0 to 5: `` $`c3'4 e3` ``, read from `_velocity`.
- New experimental `$arp` arpeggiator: an `index` signal picks which note of a chord or held keys to play.
- Drum kits: `` $`bd ~ sd ~`.kit() `` bundles a pattern per hit, accessed by name on its `k` property: `.k.bd`, `.k.sd`, etc. The default hits are `bd sd ch oh cp rs lt ht`. Name your own by passing an array to `.kit`: `` $`kick ~ snare ~`.kit(['kick', 'snare']).k.kick ``.
- Write `x` for a step whose pitch doesn't matter, such as a drum hit: `` $tr808.kick($`x ~ x ~`) ``. It plays as `0`.

### Improved

- The guide's Patterns chapter has a new Build-ups section: a four-bar riser, a speeding-up snare roll and a pumping chord that all land on the drop. `$keyframes` and `$tr909.snare` gain examples of the riser and the roll.
- The `$wavetable` docs have two new examples: bending each cycle with a `$phase` warp, and sweeping `sync` for sync tearing.
- Rename (F2) is now a lot more lenient.

### Fixed

- `$midiCV` and `$midiCC` with no `device` now hear every connected MIDI controller, including ones plugged in while a patch plays. On Windows, where only one app can use a MIDI port at a time, it hears only the controllers other modules in the patch name.
- Muting and unmuting a track no longer clicks or leaks sound into the mix and its sends.
- Examples in the docs and guide that play chords, stacked voices or resonant filters no longer clip the output.

## v0.9.0 — December 7, 2026

### Breaking

- `.scope()` takes `timebase` in place of `msPerFrame` and `trigger` in place of `triggerThreshold`, and drops `triggerWaitToRender`, since a triggered scope always draws whole sweeps; an old option name, or a `range` with its larger value first, now stops the patch with an error. A scope of only gates and triggers shows one bar from 0 to 5 V unless you set `timebase` or `range`:
  
  ```js
  // before
  lead: $saw('c3').scope({ msPerFrame: 20, triggerThreshold: 0, range: [5, -5] })
  // after
  lead: $saw('c3').scope({ timebase: 20, trigger: 0, range: [-5, 5] })
  ```

### New

- Every scope has controls beside it: switch between ROLL and TRIG, drag the trigger level, pick the timebase and voltage range, or press Auto to fit them all to the signal. Each change is written into the `.scope(...)` call, so the patch keeps it the next time it runs.
- `.scope({ split: 'stereo' })` draws the left and right of each lane side by side, one lane per row, and a split scope gathers its controls in one header above its panes. `height` sets a scope's height in pixels, and dragging a scope's bottom edge resizes it and writes the new `height` into the code.
- `.scope({ trigger: 'single' })` captures one sweep at the next trigger and holds it until you re-arm it, and `trigger: ['single', 1]` sets its level. `triggerSource` lines every lane of a scope up on one lane's trigger: `.scope({ triggerSource: 0 })`, `'L'` or `'R'` for a side of a stereo signal, or `[1, 'R']` for both.
- New `$bars` turns a length in bars into a time that follows the tempo and time signature. Give it to a time such as a delay or an envelope's decay for tempo-synced lengths, or to a pitch or frequency input for one cycle every that many bars: `$sine($bars(1 / 2))` is an LFO that repeats every half bar. Its `_seconds` and `_freq` outputs are there by name too.
- New experimental `$rotate` treats a stereo signal as a point, left as x and right as y, and turns it around `origin` (0, 0 unless set) by `angle`, where 5 is a full clockwise turn: `$rotate($stereo($saw('c3'), $saw('g3')), $saw('0.1hz').range(0, 5))` spins the stereo image.

## v0.8.1 — December 6, 2026

### New

- New experimental `$svg` traces an SVG line drawing as a phase runs from 0 to 1, as a stereo signal with left–right on the left side and up–down on the right: `$scopeXY($svg('builtin/drawings/plover.svg', $ramp('20hz')))` draws it, fitting the SVG's `viewBox` (or drawn bounds without one) with the same `fit` rules as `$v.video` (`'cover'` by default on `$scopeXY`). A drawing with several top-level groups (an editor's layers) is an animation, one frame per group, played by `frame` in seconds at the file's `data-fps` (one frame a second without it), and a file may be up to 64 MB; `switch` picks whether a new frame waits for the pen to finish its pass (`'wrap'`, the default) or cuts in at once (`'now'`), and `blend: true` morphs smoothly between neighbouring frames. Try `$svg('builtin/drawings/shapes.svg', $ramp('50hz'), { frame: $ramp('0.25hz').range(0, 4), blend: true })`. SVG files in your workspace show up in the file explorer and path completion, and the bundled drawings are listed on the Built-ins page.
- Right-click a picture or a video in the file explorer and choose **Trace to SVG...** to trace it into a line drawing: tune the tracing while you watch it as the scope will draw it, then save an SVG that `$svg` draws on `$scopeXY`. A video is sampled at the frame rate you choose, between the start and end you set, into one frame per sample, and the snippet the tool offers plays it at normal speed with `frame`. The strokes are saved in the order the pen draws them, so the jumps between them stay short, and each video frame keeps the pen route of the frame before, so the drawing holds steady on the scope while the picture does. The tool is experimental.

### Improved

- `$scopeXY` takes `fit`, matching `$v.video`: `'contain'` keeps the scope's shape inside the frame, `'cover'` fills the frame and crops the overflow, and `'stretch'` (the default) fills it whatever its shape, as `$scopeXY($stereo($sine('c3'), $sine('g3')), { fit: 'contain' })` shows.

### Fixed

- `$scopeXY` no longer scrambles its picture after a patch update changes only one side of its signal, such as adding `.gain()` to just the right side of `$stereo(x, y)`.
- `$scopeXY` holds a still drawing steady: its picture no longer smears or jumps every so often while a patch plays, because both sides of the signal now always draw the same moment.

## v0.8.0 — December 6, 2026

### Breaking

- `$reverb`, `$granular`, `$granularSampler` and `$clockedDelay` no longer limit, clip or saturate what they record or play: the input records clean at any level and any `feedback`, and a loud reverb no longer pumps or saturates. Only the feedback is still held in check, and each `quality` keeps its bit-depth grit. With `feedback` up, the `vintage`, `cleanTape` and `dirtyTape` qualities record the input cleaner and up to about 5 dB quieter than before. None of those four or `$wowFlutter` declare a fixed `-5` to `5` output range anymore, so pass explicit input bounds to `.range(…)` on their outputs. Add `$limiter` after them to catch peaks again, and `.softClip(5, 5)._tanh` before them for some of the old tape drive.
  
  ```js
  // before
  pad: $saw('c3:m7').reverb(4)
  mod: $wowFlutter(lfo).range(0, 5)
  // after
  pad: $saw('c3:m7').reverb(4).limiter(5, 6)
  mod: $wowFlutter(lfo).range(0, 5, -5, 5)
  ```

### New

- New `$convolve` convolution reverb plays any sound through an impulse response WAV, loaded like `$sampler` files, with seventeen built in, from York Minster to a tiled bathroom, a vintage plate and two springs: `sig.convolve('builtin/irs/york-minster.wav')`. `predelay` takes a signal, `length` and `reverse` reshape the response, and changing the response lets the old tail ring out under the new one.
- `.trans` works on any pattern: without `.scale(...)` it transposes by semitones, so `` $`c4 e4 g4`.trans("<0 7>") `` plays a fifth up every other cycle. A `$arrange` mixing plain and scaled sections takes `.trans` too.
- `$limiter` catches peaks at a `ceiling` (5 V by default) the instant they would pass it, then lets go over its `release`: short releases distort, long ones pump.
- New experimental `$spectralWash` reverb: it holds the level of every frequency and lets each fade on its own, for a seamless, echo-free smear. It takes `decay`, `damping`, `blur`, `shimmer` and a `freeze` gate that holds the tail.
- New experimental `$spectralEcho` reverb: it repeats every frequency at its own pace, for a scatter of echoes that thickens into a resonant tail. It takes `decay`, `size` (how far apart the echoes fall), `damping`, `blur`, `shimmer` and a `freeze` gate that holds the tail.

### Improved

- A `:=` value is now checked as the call it sits in expects: in `$keyframes([0, 5], rise := { playhead: 1, })`, autocomplete offers the other config keys such as `wrap`, and a misspelt key is flagged where it is written. The name keeps its value's type, so ``seq := $`c e` `` passed to `$saw` is still a pattern.

### Fixed

- Re-running a patch with `$wavetable` no longer cuts the audio out or freezes the editor for a moment, even with a large table such as a 256-frame Serum table. A new or changed table also loads about three times faster and takes less than half the memory.

## v0.7.0 — December 5, 2026

### Breaking

- A patch can no longer use `return` outside a function to skip the tracks after it. Comment those tracks out:
  
  ```js
  // before
  kick: $tr909.kick($`c*4`)
  return
  bass: $saw($`c2 ~ c2 eb2`)
  // after
  kick: $tr909.kick($`c*4`)
  /*
  bass: $saw($`c2 ~ c2 eb2`)
  */
  ```
- A patch cannot use `import` in any form, even for a type. Write the type out in the patch, or leave it out:
  
  ```js
  // before
  let level: import('./types').Level = 2
  // after
  let level: number = 2
  ```
- A patch cannot declare names that start with `__sl_`, which Shoreline uses itself. Rename them:
  
  ```js
  // before
  const __sl_note = 'c3'
  // after
  const note = 'c3'
  ```
- A bus or group takes its processing as a function: `$bus` and `$group` pass it their mix and play what it returns. They are no longer signals, so effects no longer chain onto them:
  
  ```js
  // before
  verb: $bus().plate().track({ gain: 3 })
  drums: $group().comp()
  // after
  verb: $bus((mix) => mix.plate()).track({ gain: 3 })
  drums: $group((mix) => mix.comp())
  ```
- `.track(…)` goes only on a track's whole value, so a const or function can no longer hold or return a track. Call `.track(…)` where the track is labelled:
  
  ```js
  // before
  function makeBus() {
      return $bus((mix) => mix.plate()).track({ gain: 2 })
  }
  verb: makeBus()
  // after
  function makeBus() {
      return $bus((mix) => mix.plate())
  }
  verb: makeBus().track({ gain: 2 })
  ```

### New

- New `phaseOffset` on `$mi.phaseDistortion`, `$mi.zOsc`, `$mi.twoOp`, `$mi.formant`, `$mi.waveshaper`, `$mi.divideDown`, `$mi.waveTerrain` and `$mi.additive` starts the oscillator part way through its cycle, so a `$super` stack of any of them holds a steady level instead of swelling as the copies drift: `$super('a2', (freq, { phaseOffset }) => $mi.twoOp(freq, { phaseOffset }))`.
- Name a value where you first write it with `:=`, and use the name later in the patch: `` $sine(seq := $`c e g`).amp($perc(seq)) ``. `:=` goes inside something larger, like a call or a list, never as a whole line or a track's whole value; on a line of its own, write `` const seq = $`c e g` `` instead. Add a type inside a call: `` $sine(seq: Pattern := $`c e g`) ``. A name belongs to the block it is written in: a function body, an `if` branch, a loop body, or one side of `?:`, `&&`, `||` or `??`. The guide's new chapter, The Shoreline language, covers this and using a track's name in other tracks, for a sidechain or to send to a bus. Tracks can read each other's names both ways.
- The Amen break ships with the app: load `builtin/wavs/amen.wav` in `$sampler` or the granular modules. The `$sampler` docs use it to chop a break and to tape-stop a loop from a button.
- `$v.video()` now exposes `._playhead`, the video's playback position in seconds as a signal that can modulate both audio and video, and `$v.video(...).audio` now decodes Opus soundtracks in addition to AAC, MP3, FLAC, Vorbis and WAV.
- Patches can use `enum`, `namespace`, class parameter properties and `<Type>value` casts, which were errors.

### Improved

- After you run a patch, the editor no longer shows a ghost `.mono()` after `$sampler` or `$grains` when the file it plays turns out to be mono. A stereo file still shows it, and editing the call brings it back until the next run.
- Path autocomplete offers only the files a call can play: WAV files for `$sampler`, `$grains`, `$wavetable` and `$wavMeta`, DX7 voices for `$mi.sixOp`, images for `$v.image` and videos for `$v.video`. A string anywhere else still lists every file.
- The editor checks patches with TypeScript 7.1's language server. A method chained on a pattern written with quotes, like `$'c e g'.fast(2)`, is now checked as the pattern it means, beside the note to write it with backticks. The same server compiles the patches you run. If it stops or restarts, a note in the window says so, with Retry when it needs your help: the patch that plays goes on, a run waits for the server, and Stop cancels the wait. A patch that could only be checked in part gets a warning, and the note says when the editor's types for the modules may be out of date or are missing.
- The editor marks two more mistakes before you run the patch: a new value for a track's name, such as `bass = $sine('c3')` after a `bass:` label, and a control value that is not written out, such as `$slider('Level', x, 0, 5)`. Mistakes with buses, sends and groups are explained in those words, and every wrong send in a `sends` option is marked at once.
- The `$tr909.kick` docs have a second example: a long-sweep house kick showing `sweep`, tuning in Hz and a touch of `$overdrive`.
- The `$comp` example "Pad pumping to the beat" now ducks the chord under an audible `$tr909.kick`, so you hear what drives the pump.
- Rename, Extract to constant, Extract to function and Inline variable check the changed patch first. None of them goes ahead if it would add an error or make a name mean something else, and Rename says why. Extract and Inline lay out only the statements they change, and are left out where moving the code could change what it does.
- Each drag of a Control panel slider or a mixer fader, pan knob or send is one undo step of its own, and undo and redo work straight after a drag in the Control panel, with the same shortcuts as in the editor, your own `keybindings.json` ones included. The code follows mixer, EQ and keyframe drags on every frame.
- Autocomplete lists your MIDI inputs only where a MIDI module takes a device, also while you type the name without quotes, and quotes the name in your Formatter style.
- `keybindings.json` marks entries that would be ignored, such as one with no `key`.
- Format Document writes the mute and solo part of a track label one way: `_` for muted, `S_` for soloed and `S__` for both. `_s_kick:` becomes `S__kick:`.
- Autocomplete lists your group tracks after the `$` of a track label: `kick$` offers `drums` when the patch has `drums: $group()`.
- The EQ and keyframe editors' keys (Delete to remove the selected point, Escape to deselect, and ? for the keyframe shortcuts), and Escape to close a panel or dialog, can be changed in `keybindings.json`, and the keyframe help shows your shortcuts.

### Fixed

- The `$mi.hiHat` examples in the docs play their patterns; they hissed steadily. Every example on the Docs panel's Types page is a patch you can run as written.
- A quick fix that adds a slider for a param you left out starts the slider at that param's default. The drum voices' pitches sit between notes, so they get an hz slider at their stock pitch, where they used to get a note slider up to half a semitone off.
- Moving a track's fader, pan knob or send in the mixer edits its `.track(...)` when it is written as `x['track']({ gain: 1 })`, rather than adding a second one.
- A track named like a JavaScript global, such as `console:`, shows its one error on the label, and none where the patch spreads or takes apart its name, as in `{ ...console }`.
- The editor accepts `.pipe(fn, ['200hz', '800hz'])`: each item reaches `fn` as the value written, so a list of frequencies or notes can set a filter's cutoff.
- A pattern's piano roll spans `history` bars when you set it, as other signals' rolls do, and draws a `$cycle` with `groove: 0` straight instead of swung by `$setGroove`. It shows the notes the sequencer actually plays when a chord has more notes than voices or a swung note is cut short, wherever the roll has scrolled to, ends chords correctly where the pattern repeats, and redraws when you resize the window, change theme or switch tabs.

## v0.6.0 — November 29, 2026

### Breaking

- `$keyframes` now plays its keyframes once every bar instead of only during the first bar, and any `playhead` loops back to the start at each whole number rather than holding the last keyframe past 1. Across the loop, the last keyframe curves into the first instead of each end holding its value; `wrap: false` holds them. To hold the last keyframe as before, turn off `wrap` and clamp your playhead:
  
  ```js
  // before
  $keyframes(frames, { playhead: ramp })
  // after
  $keyframes(frames, { playhead: $clamp(ramp, { min: 0, max: 0.999 }), wrap: false })
  ```
- `$keyframes` drops `interpolationType`: each keyframe shapes the segment after it with its own curve, and a segment without one is straight. A curve is a bend from -5 to 5 (positive starts slowly, negative starts fast), a cubic bezier `[length1, angle1, length2, angle2]` whose handles hang from each keyframe and reach up to 10 V past it, or a quadratic `[length, angle]` hanging from the middle of the line between the keyframes; any number in it can be a signal. A jump is two keyframes at the same position. `$cross` takes a `curve` as its last argument and gives it to every keyframe.
  
  ```js
  // before
  $keyframes([[0, 0], [5, 0.5], [0, 1]], { interpolationType: 'cubicInOut' })
  $keyframes([[0, 0], [5, 0.5]], { interpolationType: 'step' })
  // after, close to the same shapes
  $keyframes([[0, 0, [3.25, 0, 3.25, 0]], [5, 0.5, [3.25, 0, 3.25, 0]], [0, 1]])
  $keyframes([[0, 0], [0, 0.5], [5, 0.5], [5, 1]])
  
  // before
  $cross(4, ramp, [0, 5], 'cubicInOut')
  // after
  $cross(4, ramp, [0, 5], [3.25, 0, 3.25, 0])
  ```

### New

- Patches can be written in TypeScript: type annotations, `as` casts and generics are checked in the editor and stripped before the patch runs, so `const level: number = 0.5` just works. Syntax that would need converting rather than stripping, such as `enum`, is marked as an error.
- `$keyframes` shows an editor under the call: drag keyframes, double-click to add or remove one, drag a segment's bezier handles to shape its curve (Ctrl-drag to mirror the handle across its keyframe, Ctrl+Shift-drag to keep the curve smooth but leave the other handle's length), draw steps or ramps on the grid with the pen, and watch the playhead move; press ? in the editor for every shortcut, and `ui: false` hides it. Keyframes without a position are spaced evenly, so `$keyframes([0, 3, 4, 2])` spreads four values across the bar.
- New `.pianoroll()` draws the notes a signal plays as a piano roll under the call, naming chords in the same notation patterns use (`a2:m7`, `g2:7^1`) and lone notes by name. On a pattern it scrolls with the playhead in the middle, one repeat wide (or `history` bars when the pattern takes longer than 32 bars to repeat), showing the notes still to come where the groove will play them; on any other pitch signal it scrolls through the last 8 bars (`history`). Modules with a gate, like sequencers and `$midiCV`, bring their own; `gate` sets one for anything else. `color: 'rainbow'` gives each voice its own hue, `range` pins the keys shown, and `trace: true` draws the exact pitch as a line over the notes, so you can see a note sit flat or sharp or an LFO sweep between keys.

### Improved

- `$eq` shows its editor under the call without `ui: true`; set `ui: false` to hide it.
- The Docs panel's Types page covers every type the DSL uses, such as `Keyframe`, `BusSignal`, `PhaseWarp` and `VideoSignal`, and the Globals and Modules pages add `$input`, `$inputMono` and `$clock`. Go to Definition on any DSL name opens its docs, including a module's outputs and every `$v` video function.

## v0.5.2 — November 29, 2026

### Improved

- Keeping `.wet(...)` on the line of the effect it mixes can be turned off with **Keep .wet() on the line of the effect it mixes** in the Formatter settings.

### Fixed

- The "Add slider" and other control quick fixes lay out the code they change exactly the way Format Document does, on track lines like `bass: $saw('c2')` too, following the Formatter's quote style (backticks included) and keeping `.wet()` on the line of the effect it mixes.

## v0.5.1 — November 29, 2026

### New

- New `$comb` filter: a delay tuned to a pitch that rings at it and its harmonics. Use it to tune noise and drums to notes, pluck strings from clicks, or flange; `feedback` sets how long it rings (negative for a hollow, odd-harmonic tone), `damp` darkens each repeat, and `evenRing: true` makes every note ring for the same time.

### Fixed

- Autocomplete suggestions, hover docs and signature help no longer sometimes show every entry twice until the app is restarted.

## v0.5.0 — November 28, 2026

### Breaking

- `$mi.ringHat` is now part of `$mi.hiHat`: one trigger plays both hats, `_square` is the 808-style hat, `_ring` the ring-modulated one, and `mix` crossfades its default output from the first into the second, so you can sweep or accent between them. `$mi.hiHat` on its own sounds as before, but its `_output` is now `_square`.
  
  ```js
  // before
  hats: $mi.ringHat('a3', { trigger })
  closed: $mi.hiHat('a3', { trigger })._output
  // after
  hats: $mi.hiHat('a3', { trigger })._ring
  closed: $mi.hiHat('a3', { trigger })._square
  ```
- The `$unstable.filter.*` modules are removed. Use the filters that stay: `$lpf`, `$hpf`, `$bpf`, `$notch` and `$apf`, their `Sk`, `Ladder`, `Diode` and `Ota` variants such as `$lpfLadder` and `$lpfDiode`, `$multimode` and `$jup6f`. They take the sound, then the frequency, then `resonance` where they have one, so a call keeps its arguments, but the sound changes.
  
  ```js
  // before
  bass: $unstable.filter.lp($saw('c2'), $sine('0.1hz').range('c3', 'c6'), 3)
  // after
  bass: $lpf($saw('c2'), $sine('0.1hz').range('c3', 'c6'), 3)
  ```
- `$mi.phaseDistortion` no longer starts each new voice with a click: a new voice stays silent until its wave first crosses zero, which shaves a fraction of a cycle off its start. Set `waitForZeroCross` to `false` to hear the old start:
  
  ```js
  // before
  bass: $mi.phaseDistortion('c2')
  // after: sounding as before
  bass: $mi.phaseDistortion('c2', { waitForZeroCross: false })
  ```
- `$mi.sixOp` plays voices from DX7 `.syx` files: pass a file as its second argument, and add `#` and a voice name to pick one voice from a bank (`'/dx7/rom1a.syx#E.PIANO 1'`). Autocomplete lists every voice of every `.syx` file in your workspace. Plaits' 96 voices are built in, one file each under `builtin/dx7/plaits/`, and `bank` and `patch` are gone. It also plays up to `voices` notes at once, 2 unless you set it (up to 8), so each note's release rings on under the next; a note past the count fades out the oldest. Set `voices: 1` for one note at a time.
  
  ```js
  // before
  keys: $mi.sixOp(seq, { gate: seq, bank: 1, patch: 0 })
  // after
  keys: $mi.sixOp(seq, 'builtin/dx7/plaits/e-piano-1.syx', { gate: seq })
  ```
- The rest of the `$unstable` modules are gone too. `$unstable.reverb2` is now `$hall`, with the same sound and params, and is marked experimental, so its sound and params may still change. `$unstable.reverb` is removed: `$hall` takes the same params, so a call keeps its arguments, but the sound changes. The `$unstable.shape.*` modules are removed: use `$overdrive`, `$fold`, `$cheby` or `$softClip`, and retune `drive` or `amount` by ear, since their curves differ.
  
  ```js
  // before
  pad: $saw("c3").unstable.reverb2({ decay: 2 }).wet(2)
  lead: $saw("c4").unstable.shape.saturate("soft", 2)
  // after
  pad: $saw("c3").hall({ decay: 2 }).wet(2)
  lead: $saw("c4").overdrive(2)
  ```
- `$scopeXY` and `$v.scopeXY` draw one stereo signal: the left side moves the beam across and the right side moves it up, one trace per lane. A stereo wav holding a drawing in its two channels now plays straight into the scope. Join separate x and y signals with `$stereo`.
  
  ```js
  // before
  $scopeXY($sine('c3'), $sine('g3'), { lineWidth: 1.5 })
  // after
  $scopeXY($stereo($sine('c3'), $sine('g3')), { lineWidth: 1.5 })
  ```
- `$hz` is now `$hzToV`, naming the direction it converts beside the new `$vToHz`.
  
  ```js
  // before
  tone: $sine($hz(440))
  // after
  tone: $sine($hzToV(440))
  ```

### New

- `$lpf`, `$hpf` and `$bpf` have a second output, `._24db`: a steeper 4-pole version of the filter. Used on its own, each still gives its 2-pole sound, also available as `._12db`. A new `$notch` cuts a band instead: one null on `._12db`, two spread around the centre on `._24db`.
- Analog-modelled filters in four families, each saturating in its own way and self-oscillating at high resonance: Sallen-Key (`$lpfSk`, `$hpfSk`, `$bpfSk`, `$notchSk`), transistor ladder (`$lpfLadder`, `$hpfLadder`, `$bpfLadder`, `$notchLadder`, `$apfLadder`), diode ladder (`$lpfDiode`, `$hpfDiode`, `$bpfDiode`, `$notchDiode`) and OTA cascade (`$lpfOta`, `$hpfOta`, `$bpfOta`, `$notchOta`, `$apfOta`). Each has `._12db` and `._24db` outputs, the ladder, diode and OTA lowpasses and highpasses add `._6db` and `._18db`, and `drive` raises the level into the filter. On the Sallen-Key filters only the resonance clips, so a hot input swamps it for a wild, unruly sound.
- A brick-wall lowpass filter, `$lpfLeapfrog`, modelled on the North Coast Synthesis Leapfrog: a five-pole near-elliptic response with nulls at twice and three times the cutoff, a rippling passband that rings on sharp edges, and `resonance` that feeds it back through a clipper until it sings about a fourth below the cutoff.
- Wasp filters, after the EDP Wasp's logic-chip filter: `$lpfWasp`, `$hpfWasp`, `$bpfWasp`, `$notchWasp` and `$apfWasp`, each a 12 dB filter that turns dirty and erratic when fed a loud signal and whistles at full resonance without self-oscillating. They have no `drive` (the level you feed them is the drive) and pass no DC.
- The Docs panel has a Guide: chapters from your first sound through patterns, controls and mixing, ending in a cheat sheet, with examples to copy and your own keyboard shortcuts.
- New `$softClip` rounds off peaks above a knee so a signal never passes its `ceiling`, leaving quieter material untouched. The ceiling defaults to the audio output's full scale, so `$setEndOfChainCb((mix) => mix.softClip())` catches the whole mix before it clips at the output. `knee` sets how gradual the rounding is, from a hard clip at 0 to fully rounded at 5. `_tanh` rounds into the same ceiling along a gentler tanh curve, and saturates at every level when `knee` is 5.
- New `$vToHz` turns a pitch into its frequency in Hz, so `'200hz'` becomes 200. Feed it to `addHz` to detune by an amount set as a pitch, such as an Hz slider:
  
  ```js
  pitch.addHz($slider('offset', '1hz', '1hz', '1000hz').vToHz())
  ```

### Improved

- `$multimode` uses less CPU when only some of its outputs are patched, such as just its main output or `._lp`.
- A module with several outputs stays a bus or group when chained from `$bus()` or `$group()`, whichever output is read: `$bus().xover()._low` is a bus that tracks can send to. Its `.concat()` also takes a plain signal, which follows every output.
- Shoreline runs on Electron 45, bringing a newer Chromium with its security fixes.
- Path autocomplete in strings stays quick in workspaces with thousands of files: the list is read once and kept until files change, instead of being read from disk on every `/`.
- Code examples in the Docs panel read like the editor: hover a name to see its docs and see the same output hints. Go to Definition, or Cmd/Ctrl-click, on a module, global or type, in an example or your patch, opens its page in the Docs panel. Each example also has a copy button, so you can paste it straight into a patch.
- Format Document keeps a `.wet(...)` on the same line as the effect it mixes, so a long chain reads one effect per line, as in `.plate().wet(2)`.

### Fixed

- A param's default on its Docs panel card shows names such as `fall` (on `$slew`'s `rise`) as code, the way the editor's hover does, instead of with raw backticks.
- Deleting the file open in the editor moves to the neighbouring tab, the same as closing it.
- Clicking and then double-clicking a file in the explorer before it has loaded no longer opens it twice.
- Reopening the audio settings while devices are still being listed no longer resets the choices you made there.
- Scopes, `$v.preview` panels and inline EQ panels stay with their buffer when you switch to another tab and back, and the editor returns to where you left it.
- The docs examples for `$lpf` and `$hpf` no longer clip the output when you run them.
- `$mi.sixOp` no longer clicks at note-ons: fast attacks ramp in over half a millisecond as on Plaits, and a new note never restarts a voice that is still sounding, which clicked on voices whose oscillators restart at every note (DX7 key sync, as in `cs-80.syx`).

## v0.4.1 — November 22, 2026

### New

- On Linux, Shoreline can play through PipeWire and PulseAudio directly: pick them as the audio host in Audio Settings. With no host chosen it uses JACK when a JACK server is running, then PipeWire, then PulseAudio, then ALSA.

### Improved

- The error banner now shows the line a patch error comes from: syntax errors, errors thrown while the patch runs, and invalid module params, even when the patch has several modules of the same type.

### Fixed

- With JACK as the audio host, the output list no longer offers JACK's input, and the input list no longer offers its output.

## v0.4.0 — November 22, 2026

### Breaking

- A bus's audio can now be used only on the bus's own track, so any track can send to any bus from the mixer. Reading a bus anywhere else, by its name or through a `$bus()` kept in a `const`, is an error. The name still works in `sends`, and `.active`, `.level` and `.panning` still read the bus's mixer controls. To process a bus further, chain onto the bus track itself:
  
  ```js
  // before
  verb: $bus().plate()
  wet: $c(verb).hpf("c3")
  // after
  verb: $bus().plate().hpf("c3")
  ```
- `$wavetable` no longer turns the top harmonics of bright wavetables into harsh, out-of-tune tones (aliasing), and pitch sweeps now fade smoothly between brightness steps instead of jumping. Bright tables sound cleaner but a little less airy, most on high notes. There is no setting for the old sound, and patches need no changes.
- `$supersaw` holds a steadier sound: its saws start at phases spread so they never all line up, so the stack keeps a steady level instead of swelling as the detune drifts them; the left and right sides are centred on the same pitch, with an odd stack's undetuned saw in the centre; and raising `unison` crossfades to the bigger stack without a click. Patches with `$supersaw` sound slightly different; nothing in the patch needs to change.
- `$macro` is removed. Each of its engines has its own module: `vaVcf` → `$mi.vcf`, `phaseDistortion` → `$mi.phaseDistortion`, `sixOpA`/`B`/`C` → `$mi.sixOp`, `waveTerrain` → `$mi.waveTerrain`, `stringMachine` → `$mi.stringMachine`, `chiptune` → `$mi.chiptune`, `virtualAnalog` → `$mi.va`, `waveshaping` → `$mi.waveshaper`, `twoOpFm` → `$mi.twoOp`, `granularFormant` → `$mi.formant` or `$mi.zOsc`, `additive` → `$mi.additive`, `chords` → `$mi.chords`, `speech` → `$mi.speak` and the vowel modules, `swarm` → `$mi.swarm`, `filteredNoise` → `$mi.noise`, `particleNoise` → `$mi.particles`, `inharmonicString` → `$mi.string`, `modalResonator` → `$mi.modal`, `bassDrum` → `$mi.kick`, `snareDrum` → `$mi.snare`, `hiHat` → `$mi.hiHat`, and `wavetable` → `$wavetable`, whose built-in tables include `$macro`'s wavetables: pass a path like `'builtin/tables/mi/organ.wav'`. Where `$macro` gated the sound with `trigger`, add `$lpg` after the new module; for the `timbreAmt`, `morphAmt` and `fmAmt` sweeps, send `$perc` or `$adsr` to the param. Where you used `mix`, the replacements with two outputs take the same `mix`, crossfading their default `_blend` output from the main sound into the second one.
  
  ```js
  const seq = $`c3 eb3 g3 bb3`
  // before
  lead: $macro(seq, 'virtualAnalog', { trigger: seq, lpgDecay: 2 })
  // after
  lead: $mi.va(seq).lpg(seq, { decay: 2 })
  ```
- The trigger that restarts the cycle of `$sine`, `$saw`, `$pulse`, `$wavetable` and `$supersaw` is now `restart`, and their `sync` is internal hard sync, set in octaves: the wave runs that many octaves above its note and restarts with it, so sweeping `sync` gives sync tearing at the note's pitch. `restart` starts the cycle at the exact moment its trigger rises, so restarting from another oscillator stays in tune. Rename a trigger to `restart`, or move a sync oscillator's pitch into the note:
  
  ```js
  // before: restarted by each trigger, and a c3 stack synced to c2
  lead: $saw('c3', { sync: $clock._beatTrigger })
  keys: $supersaw('c3', { sync: $pulse('c2') })
  // after
  lead: $saw('c3', { restart: $clock._beatTrigger })
  keys: $supersaw('c2', { sync: 1 })
  ```
- `$unison`'s `spread` is now set like `$supersaw`'s `detune`: the semitones between the lowest and highest copy, 0.18 when unset, so an unset `spread` detunes the copies slightly instead of leaving them in tune. The old 0–10 scale put the outer copies `(spread / 10)²` octaves from the note; multiply that by 24 for the new value:
  
  ```js
  // before: outer copies a quarter of an octave out
  lead: $saw($unison('c3', 7, 5))
  // after: 6 semitones from lowest to highest
  lead: $saw($unison('c3', 7, 6))
  ```
- In a `.scale(...)` pattern, follow a degree with `+` or `-` marks to raise or lower it a semitone per mark, reaching notes outside the scale: `$("0 2 4 4+ 5").scale("c(major)")` plays G# as a passing note. The marks stay with the note through `.trans`, and in a just or Pythagorean scale they land on that tuning's notes. A `-` written straight after a number is now one of these marks, not a rest, so put a space before a rest that follows a number:
  
  ```js
  // before
  melody: $`0 2- 4`.saw()
  // after
  melody: $`0 2 - 4`.saw()
  ```
- `$chord` is removed: write the chord or scale as a string wherever a signal goes, and glide it through its inversions with `$inversion`. `$quantizer`'s `scale` takes the same strings, so its `root[chord]` and `chromatic` spec strings become `root:chord` and `c(chromatic)`.
  
  ```js
  // before
  pad: $saw($chord('C3[maj7]'))
  const c = $chord('C3[maj7]', { inversion: inv })
  lead: $sine($quantizer(lfo, $chord('A(minor)')))
  arp: $sine($quantizer(lfo, 'C[m7]'))
  // after
  pad: $saw('c3:M7')
  const c = $inversion('c3:M7', inv)
  lead: $sine($quantizer(lfo, 'a(minor)'))
  arp: $sine($quantizer(lfo, 'c:m7'))
  ```

### New

- The Output Device list has a System Default choice that follows your computer's default output, so unplugging headphones moves the sound to your speakers and the patch keeps playing. A device you pick by name stays put, even when it is also your computer's default and you plug in headphones. A banner says where the sound went. New installs start on it with no input, and No Input now stays off after a restart.
- The mixer shows a send dial per bus on every track and group, lettered like the buses. Turning one sets that track's send live and writes it into `.track({ sends })`, adding the send if it isn't there yet; letting go at 0 removes it. As with the other mixer controls, ⌃/⌘-drag edits the code only, and ⌃/⌘-right-click puts the code back to what is playing. A send level driven by a signal shows a locked dial that follows the signal, and the dials hide together when the mixer is too short to show them all. The pan knob draws the same way, its arc filling out from the centre.
- 25 wavetables from Mutable Instruments Plaits, Beads and Braids now ship with the app: pass a path like `'builtin/tables/mi/organ.wav'` to `$wavetable`, and the editor suggests them as you type `'builtin/'`. The Docs panel's new Built-ins page describes each table.
- New `$mi.va`, Plaits' virtual analog oscillator as its own module: a square and a saw a `detune` interval apart, with `square` and `shape` morphing each, and a `sync` output of two hard-synced oscillators for tearing sync leads. Its default `_blend` output crossfades `_dual` into `_sync` as `mix` rises.
- `$mi.noise` plays Mutable Instruments Plaits' filtered noise: noise held between ticks of a clock, from stepped crackle to smooth hiss, through a resonant filter you sweep from lowpass to highpass (`filtered`) or two bandpass filters (`bands`). Its `trigger` restarts the clock. Its default `_blend` output crossfades `_filtered` into `_bands` as `mix` rises.
- New `$mi.vcf`: Plaits' virtual analog VCF voice, a saw, square or pulse with a sub-octave square through a resonant filter that follows the pitch, with its `highpass` output beside the low-pass one. Its default `_blend` output crossfades the low-pass into the high-pass as `mix` rises.
- `$unison` has a `phase` output: feed it to an oscillator's `phaseOffset` and the copies never all line up, so the stack holds a steady level instead of swelling as they drift, e.g. `$saw(voices, { phaseOffset: voices._phase })`.
- New `$mi.chords`: Plaits' chord engine, eleven four-note chords on organ voices that turn into wavetable voices as `waveform` rises. `inversion` revoices the chord upward, and the `root` output plays its root alone. Its default `_blend` output crossfades the chord into `_root` as `mix` rises.
- New `$stereoFold` folds each note's `$unison` copies into one stereo lane, fanning them across left and right the way `$supersaw` spreads its saws, so any oscillator can make a wide unison stack: `$saw($unison('c3', 7, 3)).stereoFold(7)`. Its `width` sets how far the copies fan out.
- New `$mi.stringMachine`: Plaits' string machine, eleven four-note chords on string-machine organ voices through a low-pass filter and a stereo ensemble chorus, in one stereo lane. `tone` opens the filter and swirls the chorus in and out, and `registration` blends saw and square footages.
- New `$mi.chiptune`: Plaits' chiptune engine, chords of square waves over a stepped NES-style triangle bass on its own `bass` output. Patch `trigger` and it arpeggiates the chord instead, a note per trigger, in the direction and octave range `pattern` picks, with `decay` fading each note. Its default `_blend` output crossfades the chord into `_bass` as `mix` rises.
- `$mi` modules with two outputs now take a `mix` param and play a `_blend` output by default: as `mix` rises from 0 to 5, `_blend` crossfades from the main output into the second one. This covers `$mi.twoOp`, `$mi.waveshaper`, `$mi.waveTerrain`, `$mi.swarm`, `$mi.modal`, `$mi.string`, `$mi.particles`, `$mi.speak`, `$mi.formantVowel`, `$mi.samVowel` and `$mi.lpcVowel`. At the default `mix` of 0, `_blend` is the main output, so existing patches sound the same.
- New `$super` turns any voice into a detuned, stereo-spread unison stack like `$supersaw`'s: `$super('c3', (freq, { phaseOffset }) => $saw(freq, { phaseOffset }))`, or chained onto a signal or pattern like `$delay`: `` $`c3 e3 g3`.super((freq, { phaseOffset }) => $saw(freq, { phaseOffset })) `` stacks each note. Its `unison`, `detune` and `width` options set the copies per note, the semitones between the lowest and highest copy, and how far they fan out.
- New patches are saved as `.sl` files. Your existing `.mjs` and `.js` patches still open, run and save as before.
- Patterns play chords: write a note, a colon and a chord symbol, like `c3:M7`, `a:m9` or `g:7b9b13sus`, to play all its notes at once, and the same chord strings work anywhere a signal goes (`$saw('c3:M7')` is four voices). `^N` inverts a chord and a final `%` tunes it in just intonation. Chords are not allowed in `.scale` patterns.
- Patterns and signals play scales: a note with a scale in parentheses, like `d3(dorian)` or `c(0 2 4 7 9)`, plays every note of the scale at once, in a pattern or anywhere a signal goes (`$saw('d3(dorian)')` is seven voices). Scales are not allowed in `.scale` patterns.
- New `$inversion` glides any set of notes through their inversions: `amount` raises that many of the lowest notes an octave, crossfading the moving note between octaves so nothing clicks. Scale each voice by its `_level` output, as in `$saw(c).amp(c._level)`, and patch `gate` to invert only the notes whose gate is high, as `$quantizer` does; voices fade in and out as their gates change.
- New `$crossfade`: fades from `a` to `b` as `mix` rises from 0 to 5, for audio or control voltages alike. Modulate `mix` to morph between two oscillators, two LFOs or two melodies, or chain it as `sig.crossfade(other, mix)`.

### Improved

- A mixer meter turns red while its track clips, its levels in three shades of the theme's red. The peak readout above it holds the highest peak until you click it, and is red while that peak is above 0 dB.
- When you haven't chosen a sample rate or buffer size, Shoreline now runs at 48 kHz with a 256-frame buffer wherever your audio device supports them, instead of the device's own defaults.
- The Docs panel's Reference page is now called Modules, and the Globals page works like it: search, category filters, every example, and what each global returns. Hover docs for globals such as `$slider` and `$trackTap` now match the Globals page, and their links open it. `$delay` is listed on the Modules page.
- Examples in hovers, completions and the Reference and Docs panes, and the patch a new untitled file starts with, now use your **Quotes** formatter setting.
- ⌃/⌘-click a track's name in the mixer to jump the editor's cursor to its label, switching to the tab the mixer's tracks came from if another is showing, as with the controls in the Controls panel.
- The editor's "Add slider" quick fixes now offer `pan` on `$pan`, `offset` on `$quantizer`, `freq` and `rootFreq` on `$granular`, `$granularSampler` and `$clockedDelay`, `rate` on `$noise`, `min` and `max` on `$clamp`, and `rise` on `$slew`. Leaving those last four out still works as before.

### Fixed

- Changing the audio device keeps the patch playing, along with any recording and Ableton Link, when the new device runs at the same sample rate and buffer size. Changing the sample rate or buffer size stops playback, and a banner says so. Unplugging the output device you picked pauses the patch, and it picks up where it left off when you plug the device back in. If that device isn't connected, the sound plays on your default output until it is, and your choice and its settings are kept. If your input device is unplugged or changes its sample rate, Shoreline reopens it or tells you the input is off.
- Renaming a sample, image or video in the file explorer keeps the name you type instead of adding `.mjs` to it, and renaming a patch without an extension keeps its own extension.
- A `.scope()` on a pattern or other multi-output module now shows the output its own result is plugged into, and the module's default output otherwise (a pattern's pitch). `seq.scope()` beside `seq._gate.scope()` used to draw the gate twice; it now draws the pitch and the gate.
- Links (symlinks) in the workspace folder are followed everywhere: linked files and folders show in the file explorer and in path completions, update when their contents change, and samples, `$v.video` and `$v.image` files load through them, even when a link points outside the workspace (a sample library kept elsewhere, say). Files can be saved, moved and renamed into a linked folder, including one on another drive.

## v0.3.0 — November 20, 2026

### Breaking

- The output treats ±20 V as full scale, where it was ±40 V, so every patch plays 6 dB louder and a single voice at ±5 V sits at -12 dBFS. The meters read 0 dB at 20 V. To keep a patch at its old level, lower the main gain by half a step:
  
  ```js
  // before
  $setMainGain(5)
  // after
  $setMainGain(4.5)
  ```
- A send level in `.track({ sends: [bus, level] })` is now a linear mix amount, like `$amp`: 5 sends at full level, 2.5 at half and 0 not at all, instead of following the 12 dB-per-step `.gain()` curve. Patches with a send level between 0 and 5 send more than before, and a negative level inverts the send; to keep a send at about the same level, convert it from the gain scale:
  
  ```js
  // before: 4 on the gain scale, 12 dB down
  lead: $saw("c3").track({ sends: [verb, 4] })
  // after: a quarter of the signal
  lead: $saw("c3").track({ sends: [verb, 1.25] })
  ```

## v0.2.0 — November 18, 2026

### Breaking

- `$unstable.reverb`, `$unstable.reverb2`, `$dattorro`, `$plate`, `$reverb` and `$mi.chorus` take and give stereo lanes. Each side of the input feeds that side of the effect, and the output is one stereo lane instead of a left lane and a right lane. A pair of lanes is no longer read as left and right, so join them with `$stereo` first. Every lane of a chord now reaches both sides at its own level, so a chord drives the effect about 6 dB harder than before and no longer spreads across the sides: turn it down with `.amp()`, and spread it with `$pan` first.
  
  ```js
  // before
  const wet = $plate([$saw('c3'), $saw('g3')])
  $signal(wet[1]).outMono(1)
  $unstable.reverb($saw($chord('C3[m7]'))).out()
  // after
  const wet = $plate($stereo($saw('c3'), $saw('g3')))
  right$1m: $right(wet)
  pad: $pan($saw($chord('C3[m7]')).amp(2.5), 0, { spread: 5 })
      .unstable.reverb()
  ```
- `$sampler` and `$v.video(...).audio` play a two-channel file as one stereo lane instead of a left lane and a right lane, so `[1]` no longer picks the right side: use `$right(...)`. `$grains` plays both sides of a two-channel file in every voice, where each voice played one of its channels. Files with one channel, or more than two, play as before.
  
  ```js
  // before
  const drums = $sampler('/wavs/break.wav', $clock._beatTrigger)
  $signal(drums[1]).outMono(1)
  $signal($v.video('/clips/loop.mp4').audio[1]).outMono(2)
  // after
  const drums = $sampler('/wavs/break.wav', $clock._beatTrigger)
  beat$1m: $right(drums)
  soundtrack$2m: $right($v.video('/clips/loop.mp4').audio)
  ```
- `$granular` and `$granularSampler` give one stereo lane per lane, recording and playing each side, with `spread` scattering every grain across both. The `width` option and the `_voices` output are gone: the main output has a lane per voice, and `$pan` with `spread` fans the lanes out. `$granularSampler` plays a two-channel file in stereo on every lane. Each lane now carries its own dry signal, so a single input spread over several lanes (a chord on `freq`, say) passes its dry signal on every lane: lower `mix` or the level to taste.
  
  ```js
  // before: four voices mixed to stereo, fanned out by width
  $granular($saw($chord('C3[m7]')), $pulse('8hz'), { width: 4, spread: 2 }).out()
  // after: four stereo lanes, fanned out by $pan
  cloud: $pan($granular($saw($chord('C3[m7]')), $pulse('8hz'), { spread: 2 }), 0, { spread: 4 })
  
  // before: each voice on its own lane
  $granular($saw($chord('C3[m7]')), $pulse('8hz'))._voices
  // after: the main output
  $granular($saw($chord('C3[m7]')), $pulse('8hz'))
  ```
- `$stereoMix` is gone. `$pan` places each lane in the stereo field, with `spread` to fan a chord out, and a track sums the lanes into one stereo pair.
  
  ```js
  // before
  $stereoMix($saw($chord('C3[m7]')), { pan: -2, width: 4 }).out()
  // after
  chord: $pan($saw($chord('C3[m7]')), -2, { spread: 4 })
  ```
- `$enosc` plays in stereo: its default output `_all` puts the odd voices on the left and the even voices on the right, where it was a mono mix of every voice. `_odd` and `_even` are gone, so take the sides with `$left` and `$right`. For the mono mix at its old level, fold the output with `.mono()` and double it.
  
  ```js
  // before
  const e = $enosc('c2', $enosc.scale.harm4to7)
  e.out()
  e._odd.outMono(2)
  e._even.outMono(3)
  // after
  const e = $enosc('c2', $enosc.scale.harm4to7)
  mix: e.mono().amp(2)
  odd$2m: $left(e)
  even$3m: $right(e)
  ```
- `$ott` is gone. Build the same three-band squash from `$xover` and `$comp`, with `.pipeMix` standing in for `depth`:
  
  ```js
  // before
  $ott(drums, { depth: 4 }).out()
  // after
  const squash = { threshold: 1, ratio: 4, upwardThreshold: 0.5, upwardRatio: 4, attack: 0.003, release: 0.05, makeup: 1 }
  beat: drums
    .pipeMix((dry) => {
      const bands = $xover(dry, { lowMidFreq: '120hz', midHighFreq: '2500hz' })
      return $mix([bands._low, bands._mid, bands._high].map((band) => $comp(band, squash)))
    }, 4)
  ```
- `.send()` is gone. Send to a `$bus` with the `sends` option of `.track()`, which takes a bus track's name, a `[name, gain]` pair, or an array of them, so one track can feed several buses. A send carries the track's final signal, after its gain, pan, mute and solo:
  
  ```js
  // before
  $saw("c3").send(verb, 2).out();
  // after
  verb: $bus().plate()
  lead: $saw("c3").track({ sends: [verb, 2] })
  ```
- Tracks replace `.out()` and `.outMono()`. Put a label in front of a line to hear it in the mixer: the label names the track, `_name` mutes it, `S_name` solos it and `S__name` does both, `name$2` plays it on channels 2 and 3 and `name$2m` in mono on channel 2. `.track({ gain, pan, spread, sends })` sets how it mixes, and `.track().scope()` scopes the mixdown. The name then reads as the track's final signal anywhere in the patch (handy for sidechains). `$bus()` takes no callback: it is the mix of what tracks send to it, so chain effects on it and label the result, and other tracks send to that track's name. A bus track cannot be soloed, and keeps playing while other tracks are. The mixer's mute and solo buttons rewrite the prefix, and a soloed track plays even while muted; its fader and pan knob rewrite `.track()`, and bus tracks sit on the right, just left of the main strip. `$setOutputGain` is now `$setMainGain`, and `$trackTap` takes a track's name.
  
  ```js
  // before
  const verb = $bus((m) => m.plate().out({ label: "verb" }))
  $saw("c2").outMono(2, { label: "bass", mute: true })
  $sine("c4").send(verb, 2).out({ label: "lead", pan: -2 })
  $setOutputGain(3)
  // after
  verb: $bus().plate()
  _bass$2m: $saw("c2")
  lead: $sine("c4").track({ pan: -2, sends: [verb, 2] })
  $setMainGain(5.39)
  ```
- A stereo track plays a centred signal at its full level on both speakers, as a centred track does in a DAW, where a stereo `.out()` played it 3 dB lower. Patches written for the lower level play 3 dB louder; scale the signal down to keep the old level.
  
  ```js
  // before
  $saw('c3').out()
  // after, at the old level
  lead: $saw('c3').amp(3.54)
  ```
- The output treats ±40 V as full scale, where it was ±5 V, so a single voice at ±5 V plays at -18 dBFS and chords and mixes have room to sum. The meters read 0 dB at 40 V. `$setMainGain` defaults to 5, unity, so a patch that never set the main gain plays at the same level as before. One that set a main gain `g` sounds the same at `6.5 + 5 * log10(g / 5)`, so 4 becomes 6.02 and 2.5 becomes 5.
  
  ```js
  // before
  $setOutputGain(4)
  $saw('c3').outMono(1)
  // after, at the same level
  $setMainGain(6.02)
  lead$1m: $saw('c3')
  ```
- `.gain()`, `$gain`, `$mix`'s `gain` and a track's `gain` step 12 dB per unit: 5 is unity, 4.5 is -6 dB, 4 is -12 dB and 5.5 is +6 dB, fading to silence near 0. An old level `g` sounds the same at `5 + 5 * log10(g / 5)`, so 2.5 becomes 3.5 and 10 becomes 6.5.
  
  ```js
  // before
  $saw('c3').gain(2.5).outMono(1)
  // after, at the same level
  pad$1m: $saw('c3').gain(3.5)
  ```

### New

- Group tracks with `$group()`. A label ending in `$` and a group track's name plays into that group instead of the output, after its own pan, gain, mute and solo; the group is the track that starts from `$group()`, so chain effects on it. Groups nest, a group track can send to buses, and soloing a group plays it with all its tracks. A track's sends also pass through the gain, pan, mute and solo of every group it plays into, but not the groups' effects, so muting a group silences its tracks' sends too. The mixer shows a group with its tracks beside it and can fold them away.
  
  ```js
  kick$drums: $tr808.kick($`c ~ c ~`)
  hats$drums: $tr808.hiHat($`c*8`)
  drums: $group().comp().track({ gain: 4 })
  ```
- Patterns take `.playhead(...)` and `.ribbon(offset, length)`, the same as passing them to `.cycle({...})`. The settings carry through later pattern methods, and a later call replaces an earlier one.
  
  ```js
  melody: $`<c4 e4 g4 b4>`.ribbon(1, 2).saw()
  ```

### Improved

- Code in the release notes, both examples and short snippets, is colored the way the editor colors it.
- Writing a pattern as `$'c e g'` or `$"c e g"` now shows an error saying to use backticks (`` $`c e g` ``), with a quick fix that rewrites it.
- The quick fix that turns a value into a `$slider` now works on values inside lists and nested options, like one pitch in `$saw(['a3', 'c4'])`, a step of `$step`, a keyframe value or an `$eq` band's `gain`, and each slider gets that value's own range. On an empty `$phase.*` call such as `$phase.bend()`, it adds a slider for the amount.
- Audio settings keep the device list current on their own: plugging in or removing an interface shows up as soon as you reach for a device menu, so the Refresh Devices button is gone. Opening audio settings and starting up are faster on macOS and Windows, and Windows devices show their full names, such as "Speakers (Realtek Audio)".
- Font ligatures are now off by default in the editor and the performance window. To keep them, turn on "Font Ligatures" in the editor settings, or "Code Ligatures" in the performance settings.

### Fixed

- Saving a new untitled file or renaming an open one keeps the cursor and scroll position instead of jumping back to the top, even when saving over a file that is already open, and a new untitled file always opens at the top.
- When an edit turns a module's input stereo, the new right side carries on from the left instead of starting from silence, so a held envelope, a delay's echoes or `$granular`'s recording keep sounding on both sides without a dropout.
- In a narrow Reference pane, where the module list sits above the cards, the cards scroll again.
- The editor no longer shows a ghost `.mono()` after a mono signal that passes through `$g1`, `$g2` or `$g3`, `.lane()`, `.slice()`, `$cross`, a pattern's `.cycle()`, a `? :` or `??` choice, or a destructured `const`. `$trackTap`'s `level`, `panning` and `active` count as mono too.
- Calling `.scope()` on a pattern or other multi-output module now draws the output it feeds: `$perc($("0").scope())` shows the trigger `$perc` takes, not the pattern's pitch.
- A module call whose error a script catches with `try`/`catch` no longer leaves a broken module behind that stops the patch from running.
- The editor fonts that ship with the app now load. Picking one such as 0xProto, Hack or Iosevka used to show a fallback font unless it was installed on your computer. Recursive is now its monospaced Rec Mono Linear style, so code lines up in columns. A new install starts with the line cursor.
- Loud patches no longer saturate softly as they near full scale. The output plays every level below full scale untouched and clips only what goes past it.

## v0.1.0 — November 15, 2026

### Breaking

- A module's named outputs now start with an underscore: `seq.trig` is `seq._trig` and `$clock.beatTrigger` is `$clock._beatTrigger`.
  
  ```js
  // before
  $tr808.kick($cycle($p('c*4')).trig).out()
  // after
  $tr808.kick($cycle($`c*4`)._trig).out()
  ```
- A pattern or multi-output module plugged straight into an input now uses the output that fits it: its trigger in a trigger input, its pitch in a pitch input. Before, it always used its main output, so `$perc(seq)` read the notes' pitch as its trigger. Name the output to keep the old behavior.
  
  ```js
  const seq = $cycle($`c e g`)
  // before: the envelope read the pitch
  $saw('c3').amp($perc(seq)).out()
  // after: name the output to keep that
  $saw('c3').amp($perc(seq._cv)).out()
  ```
- `.$.` and `.$m.` are gone: chain a module directly, and follow it with `.wet(amount)` to blend it with the dry signal.
  
  ```js
  // before
  $saw('c3').$.lpf('800hz').out()
  $saw('c3').$m.lpf(2.5, '800hz').out()
  // after
  $saw('c3').lpf('800hz').out()
  $saw('c3').lpf('800hz').wet(2.5).out()
  ```
- `.mix(channels, mode)` is now `.setLanes(lanes, { mode })`. `$mix` is unchanged.
  
  ```js
  // before
  $c($sine('c3'), $sine('e3')).mix(1, 'average').out()
  // after
  $c($sine('c3'), $sine('e3')).setLanes(1, { mode: 'average' }).out()
  ```
- Scale patterns are now made with `.scale(...)` on any pattern, and `$p.s` is gone. Transpose them with `.trans`, which works after `.fast`, `.slow`, `.struct`, `.beat` and `.glide`, and on a `$arrange` of scale patterns, where each section moves within its own scale. `.scale` on a scale pattern changes its scale. `$p.s(...).add(...)` becomes `.trans(...)`, and `$p.s(...).sub(...)` becomes `.trans(...)` with negative degrees. `.add` and `.sub` on a scale pattern act on its signal instead.
  
  ```js
  // before
  $sine($p.s('0 2 4', 'c(maj)').add('0 1')).out()
  // after
  $sine($`0 2 4`.scale('c(maj)').trans('0 1')).out()
  ```
- `$clock.playhead` is a single lane counting bars (2.5 is halfway through the third bar), and stays sample-accurate however long a song runs. It used to be two lanes: the position within the bar and the count of bars. An onset that falls exactly on a sample may now fire one sample later.
  
  ```js
  // before: position within the bar
  $saw('c3').amp($clock.playhead[0]).out()
  // after
  $saw('c3').amp($clock._playhead.wrap(0, 1)).out()
  ```
- Files load by their path in the workspace, starting with `/`. `$wavs()` is gone, so a wav can live anywhere in the workspace, and `$v.image` and `$v.video` paths gain a leading `/`.
  
  ```js
  // before
  $sampler($wavs().kick, $clock.beatTrigger).out()
  $v.image('pictures/photo.png').out()
  // after
  $sampler('/wavs/kick.wav', $clock._beatTrigger).out()
  $v.image('/pictures/photo.png').out()
  ```
- `$fold` follows the 4ms Ensemble Oscillator's fold, which is gentler at low and middle `amount` settings. Raise `amount` to get close to the old sound.
  
  ```js
  // before
  $fold($saw('c2'), 2.5).out()
  // after: about the same fold
  $fold($saw('c2'), 3.7).out()
  ```
- `$lpg` `decay` settings below 0.5 now give shorter plucks; before, only the pluck's tail got shorter below 0.5. Set `decay` to 0.5 for a pluck close to the old one.
  
  ```js
  // before
  $lpg($saw('c3'), $pulse('4hz'), { decay: 0.2 }).out()
  // after: close to the old pluck
  $lpg($saw('c3'), $pulse('4hz'), { decay: 0.5 }).out()
  ```
- `$scaleAndShift`, `.amplitude()` and `.shift()` are gone. Use `.amp()` to scale and `.add()` to offset; `$amp`, `$gain`, `$add`, `$sub`, `$mul`, `$div` and `$exp` also work as functions, like any other module.
  
  ```js
  // before
  $scaleAndShift(lfo, 2.5, 1)
  $saw('c3').amplitude(2.5).out()
  lfo.shift(1)
  // after
  lfo.amp(2.5).add(1)
  $saw('c3').amp(2.5).out()
  lfo.add(1)
  ```
- `$ott`'s `depth` holds at the ends of its 0–5 range: past 5 it stays fully compressed instead of overshooting louder with the dry signal inverted, and below 0 it stays dry.
  
  ```js
  // before: depth past 5 pushed beyond the compressed signal
  $ott(drums, { depth: 8 }).out()
  // after: the same as depth 5
  $ott(drums, { depth: 5 }).out()
  ```
- `.exp()` holds an exponent below 0 at 0, so its output only ever rises with its input. For the old reciprocal powers, divide 1 by the positive power.
  
  ```js
  // before
  lfo.exp(-2)
  // after
  $div(1, lfo.exp(2))
  ```
- `.erratic()` on a ranged signal blends toward random values within its range by default, instead of shifting and clamping. Pass `mode: 'clamp'` to keep the old movement. With `mode: 'shift'` the result can leave the range, so it no longer has one: give `.range()` the input range too.
  
  ```js
  // before
  $sine('0.2hz').range(0, 5).erratic(2)
  // after
  $sine('0.2hz').range(0, 5).erratic(2, { mode: 'clamp' })
  
  // before
  $sine('0.2hz').range(0, 5).erratic(2, { mode: 'shift' }).range(0, 1)
  // after
  $sine('0.2hz').range(0, 5).erratic(2, { mode: 'shift' }).range(0, 1, 0, 5)
  ```
- The docs and messages call the elements of a polyphonic signal lanes, and the names follow. `$midiCV`'s `channels` is `lanes`, `$supersaw`'s `voices` is `unison`, `$outLane` is `$trackTap`, and `$track` is `$keyframes`.
  
  ```js
  // before
  const midi = $midiCV({ channels: 4 })
  $supersaw('c3', { voices: 7 }).out()
  $signal($outLane('bass').level)
  $track([[0, 0], [5, 1]])
  // after
  const midi = $midiCV({ lanes: 4 })
  $supersaw('c3', { unison: 7 }).out()
  $signal($trackTap('bass').level)
  $keyframes([[0, 0], [5, 1]])
  ```
- `$supersaw` makes one stereo lane per note, its `unison` saws spread from left to right, instead of one lane per saw. A chord stays one lane per note, and filters after it run on each side.
  
  ```js
  // before: seven lanes, spread by the out
  $supersaw('a3', { voices: 7 }).out({ width: 5 })
  // after: one stereo lane
  $supersaw('a3', { unison: 7 }).out()
  ```
- `.out()` plays stereo lanes in stereo, and its `width` option is now `spread`, matching `$pan`. `$input` gives stereo lanes, pairing input channels 1 and 2, 3 and 4, and so on; `$inputMono` gives one lane per channel as `$input` did. `$trackTap` gives one lane, stereo for a stereo out, and its `pan` is `panning`.
  
  ```js
  // before
  $saw($chord('C3[m7]')).out({ width: 5 })
  $input[1].outMono(0)
  $signal($outLane('bass').pan)
  // after
  $saw($chord('C3[m7]')).out({ spread: 5 })
  $inputMono[1].outMono(0)
  $signal($trackTap('bass').panning)
  ```
- `$p` is now `$`, and also works as a template tag, so a pattern can be written `` $`c e g` ``. `$p.arrange` is now `$arrange`.
  
  ```js
  // before
  $saw($p('c e g')).out()
  $p.arrange([2, $p('c')], [1, $p('e')]).saw().out()
  // after
  $saw($`c e g`).out()
  $arrange([2, $`c`], [1, $`e`]).saw().out()
  ```
- `$delay` and `.delay()` return only the delayed signal, without a `buffer` to read extra taps from. For more echo times, give `time` several values: each becomes its own feedback delay. For plain taps without feedback, read a `$buffer` with `$delayRead` at several times, as in `$delayRead($buffer(src, 1), [0.25, 0.5])`.
  
  ```js
  // before
  const echo = $delay(src, 0.25)
  echo.out()
  $delayRead(echo.buffer, 0.5).out()
  // after
  $delay(src, [0.25, 0.5]).out()
  ```

### New

- Release notes now appear in the app. Before you update, you can read everything that changed since your version, with any changes that might affect your patches listed first. After an update, a "What's new" window shows what changed, and Help → Release Notes shows the full history at any time.
- Experimental modules are now labeled in the editor: hover docs, autocomplete and the Reference pane mark them, so you know their sound and parameters may still change between releases. `$comp` and `$xover` are experimental.
- The engines of Mutable Instruments Plaits arrive as `$mi.*` modules, each knob a patchable input. Oscillators: `$mi.twoOp`, `$mi.sixOp` (DX7-style FM with patch banks), `$mi.formant`, `$mi.zOsc`, `$mi.waveshaper`, `$mi.phaseDistortion`, `$mi.additive`, `$mi.waveTerrain`, `$mi.swarm`, `$mi.divideDown`. Struck and plucked: `$mi.modal`, `$mi.string`, `$mi.particles`. Drums: `$mi.kick`, `$mi.synthKick`, `$mi.snare`, `$mi.synthSnare`, `$mi.hiHat`, `$mi.ringHat`. Speech: `$mi.formantVowel`, `$mi.samVowel`, `$mi.lpcVowel`, `$mi.speak`. And `$mi.chorus`, a stereo ensemble. Patch `$lpg` after one for Plaits' plucked sound. The drums, `$mi.modal`, `$mi.string`, `$mi.sixOp` and `$mi.speak` take an `accent` that works like it does on the `$tr808` and `$tr909` drums: 0 is an ordinary hit and 5 up to twice as loud, read as each hit is struck.
- `$enosc` plays a bank of sine voices tuned to a scale, after the 4ms Ensemble Oscillator. The voices sit on octaves and fifths unless you pick a scale from `$enosc.scale` (or write your own with `$enosc.scale.custom`). Shape the voices with `spread`, `detune`, `crossFm`, `fold`, `cheby` and `segment`, and split them across the stereo field with outputs such as `_odd` and `_even`.
- `$chord` has an `inversion` control that raises its lowest notes an octave (or drops its highest, for negative values), gliding smoothly between voicings. A new `_level` output gives each voice's loudness.
- A pattern works like any other signal: chain modules and methods straight off it, scope it, or send it out, and every use of the same pattern shares one sequencer.
  
  ```js
  const seq = $`c3 e3 g3`
  seq.saw().amp($perc(seq)).out()
  seq.scope()
  ```
  
  When a pattern or multi-output module is plugged into an input, the editor shows which of its outputs that input takes; double-click the hint to write it into your code.
- `$wavMeta('/wavs/loop.wav')` reads a wav's tempo, loops and cue points, so a patch can follow a loop's own tempo: `$setTempo($wavMeta('/wavs/loop.wav').bpm ?? 120)`.
- Typing a path that starts with `/` completes the wavs, images and videos in your workspace, and dragging a file from the explorer into the editor writes its path. The explorer lists images and videos too.
- New quick fixes: add a control for every param a module call leaves unset, turn a `$slider` back into `$c`, and extract a value to a constant or function, or inline a variable. Wrapping a single-value `$c` or `$signal` in a control now replaces the whole call.
- `$remap` can leave out `inMin` and `inMax` to map from its input's own range: `$remap($adsr(gate), 0, 1)` maps the envelope's 0–5 onto 0–1. An input without a range maps from -5–5.
- `.range(outMin, outMax)` works after any chain that keeps a signal's range, such as `.add()`, `.mul()`, `.div()` by a number, `.clamp()`, `.slew()`, `.round()` or `.erratic()`, mapping from the range that results. `$signal` takes `min` and `max` to give a value a range of its own:
  
  ```js
  $sine('1hz').range(0, 2).add(1).range(-5, 5)
  $signal(3, { min: 0, max: 10 }).range(0, 1)
  ```
- `$round`, `$floor` and `$ceil` are modules of their own, so you can call them directly, like `$floor($saw('0.5hz').range(0, 4))`, as well as through `.round()`, `.floor()` and `.ceil()`. `.wet()` after them blends the rounded signal with the original.
- `$erratic` is a module of its own, so you can call it directly, like `$erratic($sine('2hz'), 1)`, as well as through `.erratic()`, and `.wet()` after it blends the varied signal with the original. Its `min`, `max` and `mode` now work on any signal: `'clamp'` and `'blend'` keep a signal without a range of its own within -5 to 5, or within `min` and `max`.
- A lane can carry a stereo pair. `$stereo(left, right)` joins two signals into one, `$left`, `$right` and `$mono` take a side or the average back out, and `$mid`, `$side` and `$fromMidSide` work in mid/side. `$pan` places each lane in the stereo field, with `spread` to fan a chord out. Filters, oscillators, envelopes, `$buffer` delays and the other modules that work lane by lane run on each side, and a stereo signal on a param such as `$eq`'s band frequency or `$wowFlutter`'s `speed` gives each side its own. Scopes draw both sides of a stereo lane, and the editor shows a ghost `.mono()` wherever a stereo signal reaches an input that folds it to mono; accept it to write the fold into the code.
  
  ```js
  const pair = $stereo($saw('c3'), $saw('g3')).lpf('c6')
  $fromMidSide($mid(pair), $side(pair).mul(2)).out()
  $pan($saw($chord('C3[m9]')), 0, { spread: 4 }).out()
  ```
- Every signal has a `.concat(other)` method that joins it with another of the same type, lane after lane. Modules with several outputs join output by output, so `$enosc('c3').concat($enosc('g3'))._all` works and the joined result still plugs in as the output that fits; patterns join the same way.
- Choose how Format Document quotes strings under **Quotes** in the Formatter settings (or `prettier.quotes` in your config): single, double or backtick. Backtick keeps quotes only where JavaScript requires them, such as import paths and object keys; single and double turn template literals with no `${}`, line break or tag into quoted strings. New installs start with backticks; existing setups keep their quotes. Controls such as `$slider` and `$btn` also accept backtick labels and values like `` $btn(`Kick`) ``.

### Improved

- Settings open in the sidebar, which can sit on the left or the right; click the active sidebar button to close it. If you rebound keys with the `inSettingsModal` condition, it is now `settingsVisible`.
- A bottom bar opens the mixer and the docs in a resizable panel under the editor. The command `shoreline.toggleVuMeters` is now `shoreline.toggleMixer`.
- The module reference has a list of module names to jump between and category filters, and shows whether each output is a gate, a trigger, or a signal with its voltage range.
- Patches use less CPU, especially with many scopes or meters, and sounds that fade to silence no longer cost extra CPU on Intel and AMD computers.
- `$macro` is deprecated and will be removed in a later release; its docs name the `$mi.*` module that replaces each of its engines.
- Changing a `.wet()` or `.pipeMix()` amount, or `$ott`'s `depth`, while a patch plays glides to the new blend instead of jumping to it.
- Changing the amount in `.add()`, `.sub()`, `.mul()`, `.div()` or `.exp()` while a patch plays glides to the new value instead of jumping to it.

### Fixed

- `$trackTap(...).level` follows an out whose gain is a `$deferred()`.
- The mixer's mute, solo, pan and gain edit `.out()` calls correctly when the options use shorthand such as `{ mute }` or a ternary; mute no longer adds a second `mute: true`.
- Sliders, quick fixes and step highlights work on `$tr808` drums, on quoted option keys such as `{ 'phase': 0.5 }`, and on constants declared inside functions.
- An `$eq` edited from its panel inside a feedback loop stays in step with the loop.
- A huge power in `$exp`, such as 5 V to the 60th, holds at the largest value a signal can carry instead of dropping to silence at its peaks.

## v0.0.142

Releases up to and including 0.0.142 have no release notes.
