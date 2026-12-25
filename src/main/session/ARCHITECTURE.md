# Session architecture

A session lets several people edit and play one patch, each on their own
computer. One of them is the **host**, whose workspace folder, text and clock
everyone shares; the rest are **guests**. Every computer compiles the patch and
makes the sound itself. Text, control moves and samples cross the network,
never audio.

**Covers:** `src/main/session/`, `src/renderer/session/`, `src/shared/sessionTypes.ts`, `src/shared/sessionClaimTypes.ts`, `src/shared/sessionAssetSyncTypes.ts`, `src/shared/sessionEditingIpc.ts`, `src/shared/sessionPaths.ts`, `src/shared/controlCommit.ts`, `src/shared/liveControlSlotSync.ts`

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

| Channel   | Carries                                                                                           |
| --------- | ------------------------------------------------------------------------------------------------- |
| `control` | JSON messages: peers, tabs, edit owners, control moves, runs, clock pings                         |
| `yjs`     | Edits to the shared text                                                                          |
| `assets`  | Samples, images and video, in pieces                                                              |
| `rpc`     | A guest's requests to the host: open or close a tab, write a control change, update or cancel one |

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
alone and together: it takes back only your own edits.

## Whose edit is whose

An update plays only its sender's edits, so the host has to know who made each
one. It keeps track in the buffer that is playing, which includes the one still
heard while a switch to another waits for its bar; elsewhere, and before anyone
else joins, edits belong to no one.

- A **slot** is one top-level statement of a patch, usually a track. A **facet**
  is a part of one that can change by itself: a parameter, a pattern, a module.
- `hostEditLog.ts` remembers who last typed or deleted each character.
- `hostFacetTracker.ts` compares the text with what is playing, and gives every
  slot and facet that differs to its last editor.
- `hostClaims.ts` holds the result, which every peer gets so that its editor can
  outline the edits (`src/renderer/components/monaco/liveSlotStatus.ts`).

An edit stops having an owner when it plays, is put back to what is playing, or
is changed by someone else. Leaving the session does not end it.

## An update

Whoever presses Update, the host does the work (`hostPlaybackRunner.ts`):

1. **Compose.** Take the text as it is now. Where a slot does not parse, go back
   to the text without what others typed there (`ownBuffer.ts`). Then take the
   sender's edits from it and everything else from what is playing
   (`hostRunScope.ts`).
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

A newer update or a stop takes the place of one still being prepared. When what
plays changes under it, as a cancel does, it starts over from the text it was
pressed on. Control moves made since then stay in what it plays.

Cancelling takes back only the canceller's own updates. An update waiting for its
bar can hold several people's, so the host keeps what each one changed and what
plays until they land (`hostRunQueue.ts`, `hostQueuedRuns.ts`). On a cancel it
tells every engine to drop the update, returns to what plays, and queues the
others' changes again, perhaps for a later bar. They go ahead of an update still
being prepared, so they never wait for its samples. If all or part of those
cannot play without what was cancelled, whoever made them is told. A computer that
is not playing what the session returns to, such as one that joined while the
update waited, starts it (`src/renderer/app/sessionPlayhead.ts`). A cancel too
close to the bar for every peer to hear of it is refused.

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
  be dropped, as the next one replaces them.
- **While someone holds a control**, it is locked for everyone else
  (`hostControlLocks.ts`). A lock runs out by itself if its holder goes quiet.
- **On release**, the change is written into the shared text once. The host
  writes the changes that need its copy of the text one at a time
  (`hostControlQueue.ts`), and adds each one to what it counts as playing
  (`hostCommittedControl.ts`), so it is not mistaken for a pending edit.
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
