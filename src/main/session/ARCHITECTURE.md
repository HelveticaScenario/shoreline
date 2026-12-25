# Session architecture

A session lets several people edit and play one patch, each on their own
computer. One of them is the **host**, whose workspace folder, text and clock
everyone shares; the rest are **guests**. Every computer compiles the patch and
makes the sound itself. Text, control moves, MIDI and samples cross the network,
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

| Channel   | Carries                                                                            |
| --------- | ---------------------------------------------------------------------------------- |
| `control` | JSON messages: peers, tabs, edit owners, control moves, MIDI, runs, clock pings    |
| `yjs`     | Edits to the shared text                                                           |
| `assets`  | Samples, images and video, in pieces                                               |
| `rpc`     | A guest's requests to the host: open, save, rename, write a control change, update |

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

The editor uses a Yjs document outside a session too, so undo works the same
alone and together: it takes back only your own edits.

## Whose edit is whose

An update plays only its sender's edits, so the host has to know who made each
one. It keeps track in the buffer that is playing; elsewhere, and before anyone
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
   `src/main/sessionPatchStaging.ts`). The host waits for all of them, but goes
   on without a guest that cannot build the patch or has stopped answering. A
   guest that cannot get a sample stops the update.
4. **Commit.** The host picks where in the bar count the update lands: the next
   bar, the next beat, or a moment from now (`hostRunClock.ts`). It sends
   everyone the text and that position. Each engine already holds the finished
   patch and swaps it in when the position comes.

A newer update or a stop takes the place of one still being prepared.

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

## MIDI

What anyone plays on a controller or the computer keyboard plays for everyone:

```
device → sender's engine, at once
       → sender's main → host → host's engine and every other guest's engine
```

- **Out.** While a session is connected, the engine collects what the computer's
  own devices play. `localMidiCapture.ts` takes it after a moment too short to
  hear, so that a chord crosses in one message. What peers play is not
  collected, so nothing comes back.
- **Across.** Notes and pedals are sent at once and in order. While a link is
  backed up, knobs, bends and pressure wait a moment and only their latest value
  goes (`midiFlow.ts`). Samples share the link, and a note waits behind whatever
  a download already has in the network. So a download sends only as many pieces
  at once as the link carries, which keeps about one waiting there
  (`hostAssetStore.ts`).
- **In.** Messages keep their device's name, so a module that names no device
  hears everyone, and one that names a controller hears everyone's controller of
  that name. The engine adds who played each message
  (`crates/modular/src/midi/peers.rs`), so on controllers of one name each person
  still ends only their own notes and lifts only their own pedal.
- **Catching up.** After a stall, movements that later ones replace are dropped,
  on the way out (`crates/modular/src/midi/capture.rs`) and on the way in
  (`crates/modular/src/midi/peers.rs`), so a control ends where its player left
  it.
- **Leaving.** A device that closes crosses as a message without any bytes, and
  each engine lets go of what its player holds on it. The host lets go of what a
  leaving guest holds, and the other guests do so when that guest is gone from
  the list of peers. Whoever leaves lets go of what everyone else holds.

## Samples

The host lists its workspace's samples, images and video by the hash of their
contents (`hostAssetStore.ts`). A guest downloads what a patch uses, checks it
against its hash and keeps it for later sessions (`guestAssetCache.ts`). It sees
them in a folder laid out like the host's, so patches need no changes.

## Rules

- **The host decides.** A guest asks and shows the answer; it never changes
  shared state on its own, apart from typing.
- **Nothing from the network is trusted.** Every message is size-limited and
  checked against a schema (`protocolSchemas.ts`, `protocolControlSchemas.ts`),
  and every path must stay inside the workspace (`hostWorkspaceFs.ts`).
- **A peer that vanishes cannot hold anything up.** Its locks, held buttons,
  held notes and place in a preparing update all end when it leaves.
- **All peers run the same version.** A change to the messages changes the topic
  in `roomCode.ts`, so different versions never meet.
- **Slow work stays off the main thread**, since a stalled one drops
  connections.
