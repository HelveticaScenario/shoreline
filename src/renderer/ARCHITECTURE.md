# Interface architecture

The renderer is everything on screen: the code editor, the scopes and panels
inside it, the mixers, the docs and the settings. It holds the text you are
editing and shows what the engine plays. It asks the main process to run patches,
read files and reach the engine.

**Covers:** `src/renderer/`, `src/preload/`

Four parts have pages of their own: [sessions](../main/session/ARCHITECTURE.md),
[history](../main/history/ARCHITECTURE.md), [video](video/ARCHITECTURE.md) and
[the language server](../lsp/ARCHITECTURE.md),
with its client in `components/monaco/languageServer/`.

## How it is put together

`renderer.tsx` starts Monaco, the code editor, then mounts `App.tsx`. `App` calls
a hook for each job (`app/hooks/`) and passes the results to the components. The
mixers, the EQ and keyframe panels and the scope canvases are plain classes it
creates once.

State lives in six places:

| Place               | Holds                                                          |
| ------------------- | -------------------------------------------------------------- |
| React state         | Open buffers, the running patch's views, errors, layout        |
| Small stores        | State that changes often or that far-apart parts read          |
| Query cache         | Copies of what main and the engine hold, such as the settings  |
| Controller classes  | Panels, drags and canvases                                     |
| Monaco models       | The text of each buffer the editor has shown, and places in it |
| Main and the engine | Files, settings, the session, and what is playing              |

A **store** is a snapshot with subscribers. Only components that read it, through
`useSyncExternalStore`, render when it changes. Examples are
`app/transportStore.ts`, `mixer/mixerStore.ts` and `app/slotRunState.ts`.

The **query cache** is TanStack Query's. `queries/` has the hooks
that use it: the config, and what the engine load, module profile and crash
dialogs read. Other reads, such as the file list and the audio devices, belong to
the hooks that make them.

## Talking to main

`src/preload/preload.ts` puts one object, `window.electronAPI`, in the page; code
imports it from `electronAPI.ts`. Channel names and their types are in
`src/shared/ipcTypes.ts`, which main's handlers use too. Most calls wait for a
reply; the table in `src/preload/invokeApi.ts` declares them, one line each, and
their types come from the channel. The `on…` functions listen for messages from
main, and return a function that stops listening.

## Buffers and files

A **buffer** is an open file or an untitled patch. `app/bufferState.ts` is the
reducer that owns the list, and `app/hooks/useEditorBuffers.ts` joins it to
opening, saving, renaming and moving. A buffer has two names: its path, which a
save, a rename or a move can change, and a stable `id`, which ties it to the patch
run from it.

A rename or a move changes the path of every buffer in the entry
(`app/bufferRename.ts`), and what is keyed by path follows through
`app/remapPath.ts`: view states, the playing patch and its controls. A Monaco
model cannot change its path, so the buffer gets a new model that takes over the
undo history, the anchors and the history restores
(`components/patchEditor/useMovedModels.ts`). It follows the moves the buffer state
records, not the ids: in a session a new untitled buffer can have the id of a file
saved from an earlier one. In a session the host's rename
message moves the buffers, for the peer that asked as well.

The explorer's workspace tree (`components/fileExplorer/WorkspaceTree.tsx`) is a
`react-arborist` tree of the listing main sends. Dropping an entry on a folder
asks main to move it (`src/main/moveEntry.ts`), which never replaces a file and keeps
relative links pointing where they did. A save asked for during a move is written
where the file ends up, and moves that touch the same folders run one after the
other (`src/main/pathMoves.ts`). The
tree rebuilds every row when a prop changes, so its handlers reach the rows
through a ref.

The app holds every line ending as `\n`, so an offset means the same in a model, a
buffer and main. A file that has Windows line endings keeps them when it is saved
(`src/main/lineEndings.ts`).

Unsaved buffers are kept in local storage, so they survive a restart. When a file
changes on disk, a buffer without edits takes the new text. One with edits keeps
them, and its next save reports a conflict (`components/SaveConflicts.tsx`).

A session's files belong to its host, so a guest cannot save, rename or delete
them. `isManagedByHost` in `session/sessionBridge.ts` says which buffers those
are: Save is off in the menus, its shortcut shows a notice
(`components/StatusNotice.tsx`), and closing a buffer asks the host, which
answers in `components/SessionCloseRequests.tsx`.

## The editor

`components/MonacoPatchEditor.tsx` holds one editor that moves between models, one
per buffer, so each keeps its undo history. Typing goes from the model to React.
Text goes the other way only when the editor did not produce it, such as a reload
from disk (`components/patchEditor/useBufferModels.ts`).

What a patch shows inside its code has two parts:

- **Anchors.** A run reports where in the text each scope, control and panel is.
  `app/modelAnchors.ts` marks the place with a Monaco decoration, which moves as
  you type around it.
- **View zones.** These gaps between lines hold scopes, piano rolls, video
  previews and panels (`components/monaco/scopeViewZones.ts`,
  `inlinePanel/zoneHost.ts`), and follow their anchors. The Performance Window
  draws its own pictures of them all
  ([video](video/ARCHITECTURE.md#the-performance-window)).

Playing pattern steps are decorations too
(`components/monaco/moduleStateTracking.ts`). A run's result says where its patterns
are in the text that ran. Once the patch plays, each step's place is carried over the
edits made since, and follows later edits as anchors do
(`components/monaco/stepAnchors.ts`). A step that no longer reads as it did when it
ran has no highlight until an undo puts it back. Places go from statement to
statement (`components/monaco/statementCarry.ts`), and only where it is sure which one
a statement is: no highlight is better than one on a statement that isn't playing.
Text that does not parse, such as a line commented out, has no statements to go by,
so there a step goes where Monaco moved it.

The marks on code that differs from what is playing are decorations as well
(`components/patchEditor/useSlotDiffHighlights.ts`).
Each of those shows the code that still plays: inside the end of its outline, or
struck through where nothing replaces it. A statement that is gone from the text
is struck through on a line of its own (`components/monaco/removedSlotZones.ts`),
which stays put, or goes below the caret, so that the line you type on stays where
it is. While a statement does not parse, it is compared as it last parsed
(`components/monaco/keptMarks.ts`): its marks move with the text, and go once their
code is what plays or an edit replaces the whole statement. The `showPlayingCode`
setting turns the playing code off, struck through or not, and leaves the outlines.
Comparing takes reading both patches, so what a control writes
(`app/controlWrites.ts`) is compared once the control holds still.

## Pressing Update

`app/hooks/usePatchRunner.ts` owns a run:

1. Write any panel or mixer drag in progress into the text, then read the text.
2. Send it to main and wait. [The map](../../ARCHITECTURE.md) says what happens
   there. In a session, ask the host to run it. If it needs edits that others have
   not played, the banner says whose and offers to play them too
   (`app/neededEdits.ts`).
3. If the run fails, show why in the error banner, and leave the running patch's
   scopes and panels alone.
4. If it succeeds, build what the new patch shows and place its anchors at once
   (`app/patchUi.ts`).
5. Show it when the patch plays. If the patch waits for a bar, its interface waits
   until the engine reports the swap, and is dropped if the run is cancelled.
6. Ask the engine for the controls' values, and show those the user has not moved
   since (`app/engineSync.ts`), a video track's blend and levels among them. They
   include moves made while the run compiled, which its text lacks.

The engine plays on when the window reloads, and `app/hooks/usePatchPickup.ts`
picks up the patch that plays, or is about to.

## Every frame

While the clock runs, `app/hooks/useEngineFrames.ts` asks main for scope samples
and the transport, and for meters when the audio mixer is open. It asks again only once
the last reply has arrived, so slow replies never pile up. Each frame goes to:

- the scope, piano roll and meter canvases and the scopes' readouts, drawn
  directly (`app/scopeCanvases.ts`, `mixer/mixerMeters.ts`), and the EQ panels'
  spectra. A scope's buttons and menus are React (`app/ScopeControlsView.tsx`),
  and render only when a value they show changes;
- the transport store, which renders only the components that read it;
- the patch runner, which watches for a waiting run to play.

`App` does not render for any of this. Step highlights, and panels that show
moving values, poll the engine's module states on timers of their own.
`app/moduleStates.ts` shares one reply between everyone who asks at once.

## A control move, there and back

The mixers (`mixer/MixerController.ts`), the control panel
(`app/hooks/useControls.ts`) and the EQ and keyframe panels
(`inlinePanel/InlinePanelHost.ts`) work alike. A drag does three things:

1. **Engine.** Send the value to the module that plays it, with the buffer its patch
   was run from (`app/playingModuleParam.ts`). Main drops it once another buffer's
   patch plays. A video track has no module to send to: its key and the engine's
   video mix take the value (`mixer/mixerVideo.ts`).
2. **Code.** Replace the value in the model, found through its anchor or its name.
   `app/editGesture.ts` makes the whole drag one undo step.
3. **Record.** Tell `app/slotRunState.ts` the engine already plays this edit, so
   the code is not marked as waiting for an update. Writing it in the text that
   plays takes reading the whole patch, too slow for a frame of a large one, so a
   drag's steps are held as one move (`app/controlMoves.ts`) until the control
   holds still, a run starts or lands, or something reads what plays
   (`playingSource`). Once the control holds still, or a run starts or lands, the
   edit is also written in the runs on their way, and sent to main's own record of
   what plays (`src/main/submittedRuns.ts`). An EQ or keyframe call is found there
   by the text from before the drag, which is how those records still have it.

Tapping the tempo, with its key or in the header (`app/tapTempo.ts`,
`app/tempoChange.ts`), is a control move too: the engine's clock takes the value,
and `$setTempo` is rewritten or added. A run of taps is one undo step, but the
buffer's doc takes each tap at once, so text typed between them comes after them.
While nothing plays, only the code of the patch the editor shows changes, and a run
of it already sent takes the tempo once it plays. In a session the host writes the
code, moves everyone's clock and tells every window.

The mixers' faders and knobs share their gestures (`mixer/useControlGesture.ts`): a
drag and a key held down each end in one commit. In a session, moving a control
locks it for the others, and a peer that takes the lock cancels the gesture. The
keymap and keyboard MIDI mode hear a key first, and one they take never reaches a
control.

The audio mixer and the video mixer share one controller and one store
(`mixer/mixerStore.ts`), so a mute, a solo or a fader works alike on a track of
either, also from a peer or while a run is on its way. The engine says which tracks are then
heard and which show; the renderer never works that out from the solos. Each has a
panel under the editor (`components/VuMeterPanel.tsx`,
`components/VideoMixerPanel.tsx`), mounted only while it is open. They share the
panel's surface and undo keys (`components/useMixerPanel.ts`), and the strip's look
and buttons. `components/GroupedStrips.tsx` stands a group's tracks beside it in
both, folds them away, and dims a strip while a group around it is closed, since
the engine answers for each track apart from its groups. A control that a signal
or a slider sets is locked, and follows what plays without rendering React: the
meter loop paints the audio mixer's (`mixer/mixerMeters.ts`), and the frames of
the picture move the fader and the knobs of a video strip (`mixer/useVideoLevel.ts`).

A video strip also has the live picture of its track (`components/StripPicture.tsx`),
which the video renderer draws only while it is on screen. In a lower panel a video
strip hides its knobs, then the picture, then the blend, each by a container query
in `components/VideoMixerPanel.css` on the height that its parts need.

Going back, the control panel reads its sliders and buttons from the visible text
and pairs them with the running patch's modules (`app/controlBinding.ts`), so
typing a number moves the slider. The mixers and the inline panels show the patch
that is playing, and take new values when a run lands.

The mixers write to the buffer their tracks came from, whichever one the editor
shows, and undo from one of their controls acts on that buffer too
(`mixer/tracksBuffer.ts`). That buffer is known by its path alone, which follows a
rename, a move or a save, open or closed, also after a stop, since the mixers still
show the tracks. While it is closed, a move changes the sound alone, though a session
still takes the move for a file that this window closed. A file opened again takes
the moves of Main while the editor shows it, and all moves from the next update. An untitled buffer
that closes is gone, since the next one can take its name.

Ctrl/Cmd in a mixer or an EQ panel changes the code alone, and leaves a
**ghost**: the code's value, drawn beside the one you hear or see. The blend menu
(`components/BlendMenu.tsx`) has a dot for it. The video mixer shows one only where
the code can take the value.

## Docs, settings and commands

- **Docs** (`components/DocsPanel.tsx`): module pages come from the engine's
  schemas, most others from `src/shared/dsl/`. The guide's chapters are MDX files,
  ordered by `docs/guide/chapterList.ts`.
- **Settings** live in a config file main owns. `queries/config.ts` holds the
  window's one copy and writes single fields, and `settings/useSettings.ts` picks
  those that change how code and the performance view look. Main sends changes
  back, hand edits included.
- **Commands** are registered by name (`keybindings/commands.ts`), and the menu,
  command palette and keymap run them from there. One run by a key or a click also
  takes that event, which times a tapped tempo.
- **Look.** Colors, type sizes, spacing and corners come from `design/tokens.css`
  for the page and `design/tokens.ts` for Monaco and canvases. Dialogs, buttons,
  banners, tabs and form fields come from `components/ui/`, which wraps Base UI
  where focus and keyboard handling are needed.

## Rules

- **Nothing that changes every frame goes in `App`'s state**, or the whole tree
  renders each frame. Draw it to a canvas, or put it in a store.
- **Edit an open buffer through its model.** Setting React's copy replaces the
  whole text, and can overwrite newer typing.
- **Never keep an offset across an edit.** Use an anchor, or find the place again;
  otherwise a control writes over the wrong code.
- **Release a patch's anchors when it leaves the screen.** Models outlive runs, so
  forgotten decorations pile up.
- **End every edit gesture.** That closes its undo step and hands the change to
  the buffer's shared document.
- **Syntax stays in `src/lang/`.** Panels ask it where a value is and what edit
  sets it, so they agree with the compiler.
- **Every component and hook must compile with React Compiler**, which adds the
  memoization. It silently skips code it cannot handle, so `pnpm lint` fails on a
  skip. A function using a library object that changes in place opts out with
  `'use no memo'`.
- **No raw colors, type sizes, corners or shadows in component styles, and shared
  tokens match.** `design/tokens.test.ts` checks both, and text contrast.
