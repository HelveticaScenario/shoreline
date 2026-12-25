# History architecture

Every patch in the workspace folder keeps a history of what it played, in a file
of its own in the hidden `.shoreline` folder. The History panel lists it as one
tree, shows any point against the live buffer, and puts one back in the editor.

**Covers:** `src/main/history/`, `src/main/playedRuns.ts`, `src/renderer/history/`, `src/shared/historyIpc.ts`, `src/shared/historyOrder.ts`, `src/shared/historySchemas.ts`, `src/shared/historySlots.ts`, `src/shared/historyTypes.ts`, `src/shared/patchVersionStamp.ts`, `src/preload/historyApi.ts`, `src/main/session/guestHistoryClient.ts`

## The file

Each line is one JSON record (`historyRecords.ts`), and lines are only ever added:

| Record     | Holds                                                                                          |
| ---------- | ---------------------------------------------------------------------------------------------- |
| **Update** | The text that played, the update before it, the tempo and bar, what changed and who changed it |
| **Tag**    | A star or label set on an update, or taken off, and who did it                                 |
| **Path**   | Where the patch is, so a patch without an ID in its header can be found                        |

A record is stamped later than the one it follows, even when the clock ran back, so
sorting by time and ID lists a history in order. IDs are random, and folding the
records (`historyFold.ts`) gives the same answer in any order and with any line
twice. So Git can join two computers' histories by keeping both sets of lines, and
an edit made on each becomes two branches. The writer (`historyWriter.ts`) asks Git
for that in `.shoreline/.gitattributes`.

The file is named after the history's ID. Saving a patch writes that ID into the
header Shoreline keeps hidden at the top of the file
(`src/shared/patchVersionStamp.ts`), so the two stay together when the patch is
renamed anywhere. Playing never writes to the patch's file. Until its next save, a
patch without an ID is known by the path its history names
(`patchIdentities.ts`). A new history's ID is then a hash of the patch's path and
text, so two computers that start on the same patch start the same history. A
copied patch holds its original's ID: it gets a history of its own, and its own ID
with its next save.

An untitled buffer's history is kept in memory under the buffer's ID, and written
once the buffer is saved. It is lost with the buffer when that closes unsaved.

## Recording

```
engine lands an update ─> played runs ─> recorder ─> store ─> writer
```

- `src/main/playedRuns.ts` notices that what plays has changed: a run landed, a
  control moved, or the engine stopped. A cancelled run is never heard of.
- `historyRecorder.ts` turns that into an update that follows the history's
  **head**, the update last played or restored. Moves of one control become a
  single update once the control rests.
- `playedText.ts` picks the text to keep. A session run plays only its sender's
  edits and is made of bare statements, so its text goes back into the layout of
  the buffer it came from, comments and all.
- `historyStore.ts` finds the history of a file or untitled buffer. When Git brings
  records along with the file's new text, the head (`historyHeads.ts`) moves to the
  newest of them. When Git takes records away, as switching branches can, the next
  one recorded writes them back first, so the file never holds records without the
  path they belong to.

`historyWiring.ts` joins these to the app.

## Starring

A star or label marks a point to find again, and the panel's Starred view shows
only those, each following its nearest marked ancestor. Saving a patch writes the
file and then stars, so a save is never a point of its own: the file holds the
buffer's text, the star points at a sound. The star goes to:

1. the run of the patch waiting for its bar, once it lands. If it is cancelled,
   nothing is starred. A star given while a run compiles, or while a session's
   guests prepare it, waits to see whether the engine takes the run;
2. or else the history's head, which is the restored update after a restore.

A patch that never played has nothing to star. When the buffer holds code the
starred update does not play, the app says so.

## Restoring

The update's text replaces the buffer's as one undo step, and the next run follows
that update, which starts a branch. Nothing plays until then. Undoing that step
takes the restore back too, unless another player has edited the buffer since: the
undo is recognised by the text it brings back. A run follows the restore that stood
when it was submitted, whatever is restored or undone while it waits for its bar.
History holds only what played, so the user is asked first when the buffer's code
never did.

## In a session

The host records everyone's updates and control moves, each with its player's name
at the time. A guest records nothing from the moment it joins: it reads, stars and
labels in the host's histories through the session
(`src/main/session/guestHistoryClient.ts`), and the host adds the guest's name. A
star is placed by what plays on the host when it arrives. Only the host restores,
and is asked first, as a restore replaces the whole shared buffer.

## Rules

- **Never change or remove a line.** To undo a tag, add a record.
- **Nothing waits for history.** A run or a control move goes on at once. A failed
  write is tried again, and never fails what it recorded.
- **An update's text is text the engine played.** Other code never reaches history.
- **Skip what you cannot read.** A half-written line or a record from a newer
  version must not hide the rest.
