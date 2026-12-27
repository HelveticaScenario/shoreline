# History architecture

Every patch in the workspace folder keeps a history of what it played, in a file
of its own in the hidden `.shoreline` folder. The History panel lists it as one
tree, shows any point against the live buffer, and puts one back in the editor.
When a read fails, the panel says so and keeps the rows it last read.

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
with its next save. So does a patch that played while its file was away, when the file
comes back with an ID no history has.

An untitled buffer has no file, so its history is kept the same way in the app's own
data folder, under a path made from the buffer's ID. It is there again when the
buffer comes back after a quit or a crash: the window's list of unsaved buffers is
written to disk whenever such a history changes. Closing the buffer unsaved deletes
the history. Saving it moves the history to the workspace. The app's own copy first
notes the file it was saved as, and goes only once the workspace holds every update.
A move that a crash or a failed write cut short is finished when that workspace next
opens.

When the window opens, it names the unsaved buffers that came back, and a host's
session adds the untitled buffers it shares. The histories of all other untitled
buffers are deleted, as a new buffer may take their IDs (`patchHistories.ts`). A
guest's window that opens again does the same for the buffers the guest set aside.

## Recording

```
engine lands an update ─> played runs ─> recorder ─> store ─> writer
```

- `src/main/playedRuns.ts` notices that what plays has changed: a run landed, a
  control moved, or the engine stopped. A cancelled run is never heard of.
- `historyRecorder.ts` turns that into an update that follows the history's
  **head**, the update last played or restored (`restores.ts`). Moves of one control
  become a single update once the control rests, or once anything is previewed,
  starred or restored (`movingControl.ts`). `runOrigins.ts` knows which patch each run is of, as buffers
  are saved and files move while it waits.
- `historyStore.ts` finds the history of a patch. A patch whose file is gone still
  has its history, as saving the buffer brings the file back. The store hears of a
  move or a save the moment it happens and changes the histories in turn, so a play
  from just before still finds its file.
- `historyWriter.ts` appends what is new every 300 ms and tries again when that
  fails. It never creates a workspace folder that is gone.

A history read from disk has no last played update, so its head is the newest update
that played the text its buffer started from: the unsaved code that came back with
the window, or else the file's text. When no update played that text, it is the newest
update of all (`historyHeads.ts`). So a restored update that was edited and not
played before quitting is forgotten, and a run then follows the newest one.

Another computer's records move the head only when the file's text changed and one of
them played the new text, as with a Git pull. While the file stays as it was, the head
does too, so unsaved code played here keeps its place. It also stays on what played
while the patch's file was away.

When Git takes records away, as switching branches can, the next one recorded writes
them back first, so the file never holds records without the path they belong to. The
writer first looks which of them the file has again. Each is written back as the line
it was, as Git keeps a line both branches hold only once when it joins them.

`historyWiring.ts` joins these to the app.

## What it costs

Every update holds the patch's whole text, and so does every control that was moved
and came to rest. Nothing is ever cleaned up, so the file of a large patch grows by its
size with each. A history that was opened stays in memory until another workspace
opens. The list of what an update changed is made on the main thread as it is
recorded, which takes tens of milliseconds for a patch of a thousand lines. Finding
which history a patch has reads every history file through once as the workspace
opens, a piece at a time, and keeps only the paths.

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
never did. Closing the preview before the restore is answered takes it back.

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
  version must not hide the rest. A history file that cannot be read at all fails the
  panel's read, while recording goes on without what it holds.
- **Stay in the folder.** A workspace may come from anyone, so a link in place of a
  history file is not followed, and a path that leaves the workspace is skipped. A
  linked folder inside the workspace counts as part of it, as in the file explorer.
