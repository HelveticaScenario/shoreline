# History architecture

Every patch in the workspace folder keeps a history of what played and what was
saved, in a file of its own in the hidden `.shoreline` folder. The History panel lists
it, shows any moment against the live buffer, and puts one back in the editor.

**Covers:** `src/main/history/`, `src/main/playedRuns.ts`, `src/renderer/history/`, `src/shared/historyIpc.ts`, `src/shared/historyOrder.ts`, `src/shared/historySchemas.ts`, `src/shared/historySlots.ts`, `src/shared/historyTypes.ts`, `src/preload/historyApi.ts`, `src/main/session/guestHistoryClient.ts`

## The file

Each line is one JSON record (`historyRecords.ts`), and lines are only ever added:

| Record     | Holds                                                                           |
| ---------- | ------------------------------------------------------------------------------- |
| **Update** | The text that played, the update before it, the tempo and bar, and what changed |
| **Save**   | The text saved, the save before it, and the update playing the same text        |
| **Tag**    | A star or label set on a record, or taken off                                   |
| **Path**   | Where the patch is, so that a rename does not move the history                  |

A record is stamped later than the one it follows, even when the clock ran back, so
sorting by time and ID lists a history in order. IDs are random, and folding the
records (`historyFold.ts`) gives the same answer in any order and with any line
twice. So Git can join two computers' histories by keeping both sets of lines, and
an edit made on each becomes two branches. The writer (`historyWriter.ts`) asks Git
for that in `.shoreline/.gitattributes`.

The first record's ID, which names the file, is a hash of the patch's path and
text, so two computers that start on the same patch start the same history. When a
file renamed away from that path already has the ID, the new file's is random. That
record holds the text the file had before anything was recorded, which may never have
played. The first run or save writes it; looking at a patch without a history writes
nothing.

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
- `historyStore.ts` finds the history of a file. A patch renamed outside
  Shoreline is known by its last saved text. When Git brings records along with the
  file's new text, the heads (`historyHeads.ts`) move to the newest of them. When Git
  takes records away, as switching branches can, the next one recorded writes them
  back first, so the file never holds records without the path they belong to.

`historyWiring.ts` joins these to the app.

## Restoring

Restoring first saves the buffer's text, unless history already holds it. The
moment's text then replaces it as one undo step, and the next run or save follows
that moment, which starts a branch. Nothing plays until the next run. Undoing that
step takes the restore back too: the next run or save follows what it would have.

## In a session

The host records everyone's updates, control moves and saves. A guest records
nothing from the moment it joins: it reads the host's histories through the session
(`src/main/session/guestHistoryClient.ts`), and cannot tag or restore. A restore
replaces the whole shared buffer, so the host is asked first.

## Rules

- **Never change or remove a line.** To undo a tag, add a record.
- **Nothing waits for history.** A run, a control move or a save goes on at once.
  A failed write is tried again, and never fails what it recorded.
- **An update's text is text the engine played**, except for a history's first
  record. Other code that never ran reaches history only through a save.
- **Skip what you cannot read.** A half-written line or a record from a newer
  version must not hide the rest.
