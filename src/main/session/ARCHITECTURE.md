# Session architecture

A session lets several people edit and play one patch, each on their own
computer. One of them is the **host**, whose workspace folder, text and clock
everyone shares; the rest are **guests**. Every computer compiles the patch and
makes the sound itself. Text, control moves and samples cross the network,
never audio.

**Covers:** `src/main/session/`, `src/renderer/session/`, `src/shared/sessionTypes.ts`, `src/shared/sessionClaimTypes.ts`, `src/shared/sessionAssetSyncTypes.ts`, `src/shared/sessionEditingIpc.ts`, `src/shared/sessionPaths.ts`, `src/shared/controlCommit.ts`, `src/shared/playingControls.ts`

The code is split by role, and the file names say which: `host*.ts` runs on the
host, `guest*.ts` on a guest, and the rest on both. `sessionManager.ts` is the
door for the rest of the app, and holds one `hostSession.ts` or one
`guestSession.ts` at a time. The renderer's half, which ties shared text to the
editor, is in `src/renderer/session/`.

## Connecting

The host's room code is hashed into a topic on Hyperswarm, a peer-to-peer
network, where guests find the host (`roomCode.ts`). Guests connect to the
host, never to each other, so the host relays everything.

On a Mac, both sides ask for the local network permission as the session starts
(`localNetworkPermission.ts`). macOS asks only when an app first reaches out to
its network, and a host otherwise reaches out only to answer a guest. A guest that has found the host
but cannot reach it keeps trying for longer than one that found nobody, so the
user has time to click Allow (`guestConnection.ts`).

A guest that connects waits in the lobby (`hostJoinGate.ts`), and can ask
nothing of the host until the host lets it in. It then gets a welcome with
everything it needs: the peers, the files, the open tabs, the clock, and the
patch that is playing.

The host remembers each guest by a key made from a secret on the guest's
computer and the room code (`installIdentity.ts`). A guest that rejoins gets its
color and its pending edits back, and no host can recognise it in another room.

Each connection carries four channels (`protocol.ts`):

| Channel   | Carries                                                                                                                   |
| --------- | ------------------------------------------------------------------------------------------------------------------------- |
| `control` | JSON messages: peers, tabs, edit owners, control moves, runs, clock pings                                                 |
| `yjs`     | Edits to the shared text                                                                                                  |
| `assets`  | Samples, images and video, in pieces                                                                                      |
| `rpc`     | A guest's requests to the host: open or close a tab, write a control change, update or cancel one, read or star a history |

A `control` message too big to send whole goes compressed and in pieces
(`controlChunks.ts`).

## Shared text

Each file is a Yjs document, which merges edits made at the same time. A
keystroke travels:

```
editor → renderer's document → main → host → every other guest with the file open
```

`workspaceDoc.ts` keeps main's copies on both sides. The host's copy is the one
that counts, and only the host writes files to disk (`hostFileStore.ts`). A file
that changes on the host's disk during a session counts as the host's edit.
A document holds text and nothing else: Yjs lets a guest put other things in it,
which would throw off every edit made by offset, so a message with any of them
in it is dropped whole (`textUpdate.ts`).

What you type before a file's shared text has arrived is carried over to it
(`src/renderer/session/yjsRebase.ts`).

The host tells everyone of a rename before it sends the new tab list, so each
guest moves the open tab along rather than closing it and opening another. A save
that arrives while the host renames its file waits, and is written at the new path.

A guest edits, and leaves the files to the host: it cannot save, create, rename,
move or delete one. The host answers no request that would
(`hostRpc.ts`), and the guest's own `sessionManager.ts` and interface refuse
first.

The host also owns the list of open tabs (`hostOpenEditors.ts`). A guest asks for
a new untitled buffer or a close, and its own tabs change when the host's list
does. A tab without unsaved edits closes at once. Otherwise the host's user is
asked to save, drop or keep the edits
(`src/renderer/components/SessionCloseRequests.tsx`), and a guest hears if the
tab is kept. A tab someone has typed in since the host's user chose to save stays
open. A closed file is read from disk again when it is next opened, as another
program may have changed it. The host never gives an untitled number out twice in
a session, as a guest may still hold the text of a closed one.

The editor uses a Yjs document outside a session too, so undo works the same
alone and together: it takes back only your own edits. Where someone else has
changed the text since, `src/renderer/session/yjsUndoSteps.ts` works out from the
document who wrote and deleted each character since the step, and leaves what
`undone` in `src/lang/` says: their code stays, whole, with the braces and commas
it needs, and what they deleted stays gone. Of what would break code, only the
least waits: the word, the entry or the method, and the rest of the step is undone
in its turn. It is undone along with the step before it, once that leaves code that
can play. Code that was broken before the step comes back as it was where nobody
else has written in its statement since. Where someone else has changed code that
was moved, cutting it and pasting it are undone as one step, so it stays where it
is (`src/renderer/session/yjsUndoMoves.ts`). A step that has nothing left to take back
is skipped. Redoing gives back just the text there was. Only the statements around
what a step did are looked at, so undo is quick in a long patch too.

Every edit goes into a document through `replaceInText` (`src/shared/yText.ts`),
which puts it right after the character it was typed after, before anything others
deleted there. If they undo that, it comes back on the side it was on. What is put
in front of code, such as a comment mark, a call or the start of a word, goes right
before that code.

## Whose edit is whose

An update plays only its sender's edits, so the host has to know who made each
one. It keeps track in the buffer that is playing, and in any other that an
update waits to play; elsewhere, and before anyone else joins, edits belong to
no one.

- `sharedBuffers.ts` holds each of those as what plays and a list of changes to
  it, each held by one performer, and is handed every edit with its author.
  [Whose edit is whose](changes/ARCHITECTURE.md) says how the changes are kept
  apart, and what is proved about them. A track or module that has never played
  is one claim, and so is each value in code that plays.
- A **slot** is one top-level statement of a patch, usually a track. A **facet**
  is a part of one that can change by itself: a parameter, a pattern, a module.
  The editor outlines edits by these, so the buffer looks up who holds each one.
- `hostClaims.ts` holds the result, which every peer gets
  (`src/renderer/components/monaco/liveSlotStatus.ts`).

An edit stops having an owner when it plays, is put back to what is playing, or
is changed by someone else. Leaving the session does not end it.

## Text that does not parse

Someone is always halfway through a line, so shared text rarely parses as a
whole. It stays as it was typed, and stops only the updates of whoever wrote it:
an update is what plays with its sender's own changes made, so no code that anyone
else has typed since is in it, even in the same line. Only the braces around the
sender's entries and the commas between them can be someone else's.

## An update

Whoever presses Update, the host does the work (`hostPlaybackRunner.ts`):

1. **Compose.** Take the text as it was at the press, and from it all of the
   sender's claims and no code of anyone else's (`hostUpdate.ts`). The update is
   refused if the sender's own edits are unfinished. If they need code someone
   else has not played, such as a new `const` or track, the sender is asked first. If
   they agree, that code plays as it was at the press, and its owner keeps
   whatever they have changed in it since. They are asked again if the update
   needs anything they were not shown.
2. **Check.** Run the result without playing it. Any error refuses the update,
   and only the sender sees it.
3. **Prepare.** Every computer fetches the samples it lacks, compiles the text
   and builds its modules (`hostAssetBarrier.ts`, `guestPrepareAssets.ts`,
   `src/main/sessionPatchStaging.ts`). The host (`hostRunPrepare.ts`) waits for
   all of them, but goes on without a guest that cannot build the patch or has
   stopped answering. A guest that cannot get a sample stops the update.
4. **Commit.** The host picks where in the bar count the update lands: the next
   bar, the next beat, or a moment from now (`hostRunClock.ts`). It sends
   everyone the text and that position. Each engine already holds the finished
   patch and swaps it in when the position comes.

Updates from different people land one after another. A newer update by the same
person, or a stop, takes the place of theirs. When what plays changes under an
update still on its way, as a cancel does, it starts over with the edits its
sender had when they pressed it (`runRequest.ts`).

Cancelling takes back only the canceller's own updates. An update waiting for its
bar can hold several people's, so from the first of them on the host keeps two
copies of what plays and of whose each edit is (`playingState.ts`,
`playingBuffers.ts`): one with the update and one without. Every edit and control
move goes into both until the bar comes. On a cancel the copy without the update
takes over, every engine drops the update, and the others' are asked for again, as
they were pressed, ahead of anything still on its way. They may land on a later
bar. One that needs an edit of the canceller's cannot play, and whoever sent it is
told. A computer that is not playing what the session returns to, such as one that
joined while the update waited, starts it (`src/renderer/app/sessionPlayhead.ts`).
A cancel too close to the bar for every peer to hear of it is refused.

## One clock

The host's clock says which bar plays at which moment, at what tempo
(`hostRunClock.ts`).

Any peer can change the tempo or time signature by editing `$setTempo` or
`$setTimeSignature` and pressing Update. The host runs the patch to check it
before it plays, and sets the clock to the values that run gives, so they can
come from a variable or a calculation. A patch that sets neither plays at 120 BPM
in 4/4.

Guests measure how far their computer's time is from the host's by exchanging
pings, trusting the quickest replies most (`guestClockSync.ts`, `clockSync.ts`).
The engine turns that into a position in the bar
(`crates/modular/src/session_clock.rs`). Ableton Link is off during a session, as
both would set the tempo.

## Control moves

A control move travels twice: as a value to hear now, and as a change to the
code.

- **During a drag**, each move goes through the host to every engine
  (`hostLiveControl.ts`) and shows in every editor as a preview that is not yet
  in the shared text (`src/renderer/session/yjsPreview.ts`). These messages may
  be dropped, as the next one replaces them. Sound and picture glide between them
  (`src/renderer/app/remoteControlPreview.ts`).
- **While someone holds a control**, it is locked for everyone else
  (`hostControlLocks.ts`). A lock runs out by itself if its holder goes quiet. Each
  level of a video track has a lock of its own; a mute, a solo and a blend are one
  click and have none (`src/shared/controlLockIds.ts`).
- **On release**, the change is written into the shared text once. The host
  writes the changes that need its copy of the text one at a time
  (`hostControlQueue.ts`), and writes each one in what it counts as playing too
  (`src/shared/playingControls.ts`), so it is not mistaken for a pending edit.
- **While an update is on its way**, from when it is asked for until it lands,
  every control that moves is written in it too (`comingRun.ts`), whether or not
  the file plays yet, so it lands with each control as it was last left. A slider
  or toggle that does not play yet changes only the text, so the host reads that
  move from there (`hostLiveControl.ts`).
- **Whoever holds the code still does.** Each edit is sent with what made it
  (`EditKind` in `src/shared/sessionTypes.ts`): typing, a control, undoing or
  redoing what was typed, or formatting. `src/renderer/session/yjsDocEntry.ts` tells them
  apart, and undoing what a control or formatting wrote is the same kind again.
  Formatting changes the layout of what the host counts as playing too, so it
  leaves nothing pending but the little that would change someone's update.
  The host takes a guest's word for it, as anyone in a session can run any code
  in it. Text that peers merge, as when one rejoins, counts as typed. See
  [whose edit is whose](changes/ARCHITECTURE.md).
- **A held `$btn`** is let go for everyone if its holder leaves
  (`hostHeldGates.ts`).

## Samples

The host lists its workspace's samples, images and video by the hash of their
contents (`hostAssetStore.ts`). A guest downloads what a patch uses, checks it
against its hash and keeps it for later sessions (`guestAssetCache.ts`). It sees
them in a folder laid out like the host's, so patches need no changes.

Anyone can cancel the download an update waits for, which cancels the update for
everyone. A guest cannot cancel one it makes to catch up with what already plays,
as it alone would then hear something else. That one ends with the update or the
playback it is for.

## Rules

- **The host decides.** A guest asks and shows the answer; it never changes
  shared state on its own, apart from typing and the sound of a control or MIDI
  note it plays.
- **Nothing from the network is trusted.** Every message is size-limited and
  checked against a schema (`protocolSchemas.ts`, `protocolControlSchemas.ts`),
  and every path must stay inside the workspace (`hostWorkspaceFs.ts`).
- **Only the host changes files.** Give a guest no request that writes, creates,
  renames or deletes anything in the workspace folder.
- **A peer that vanishes cannot hold anything up.** Its locks, held buttons and
  place in a preparing update all end when it leaves.
- **All peers run the same version.** A change to the messages changes the topic
  in `roomCode.ts`, so different versions never meet.
- **Slow work stays off the main thread**, since a stalled one drops
  connections.
