# Issue #597 Stage 3: Patch History and the History Explorer

Every patch file in a workspace keeps an append-only history of what played
and what was saved, in `.shoreline/history/`. The History tab in the sidebar
browses it, previews any node against the live buffer, tags it, and restores
it into the editor so the next run starts a branch.

## User-visible behaviour

- **Recording.** Each run that changes what plays adds an update node; a run
  that plays the same text, a cancelled run and a queued run that never lands
  add nothing. Slider, button, mixer, EQ and keyframe edits that change what
  plays add an update too, consecutive edits of one control making one node.
  Each save adds a save node holding the exact buffer text, broken or
  unapplied, linked to the update that plays when the saved text is that.
- **History tab** (sidebar activity bar, `History` icon) shows the active
  file's history in three views: **Saves** (the save spine), **Tagged** (nodes
  with a label, star or scene) and **All Updates**. Rows sit on thin branch
  rails, newest first. Updates, saves and the node now sounding have distinct
  markers. Each row shows its time, tempo, bar, author (in a session) and the
  facets that changed (`+pad`, `bass: cutoff 800`, `−lead`).
- **Tags.** A row's menu stars it, adds, renames or removes a label, and names
  it as a scene (`intro`); a scene name points at one node, so naming another
  node `intro` moves it.
- **Preview.** Clicking a row covers the editor with a read-only view of that
  node, its changes against the live buffer highlighted in the slot diff look,
  under a banner naming the node with **Restore** and **Close**. `Esc` or
  Close returns to the live buffer, untouched; audio never changes.
- **Restore** replaces the buffer's text with the node's as one undoable edit.
  If the buffer holds text that neither plays nor is saved, it is first kept
  as a save node marked "Unsaved edits", so nothing is lost. The next run or
  save branches from the restored node.
- **Sessions.** The host's workspace holds the history. The host records
  every peer's runs and saves under their names. Guests browse and preview
  the host's history; tagging and Restore are the host's.
- **Untitled buffers** get no history until saved; the first save starts it.
  Files outside the workspace folder get none.
- `.shoreline/.gitattributes` gets `history/**/*.jsonl merge=union`, so git
  merges two machines' histories into sibling branches. Ignoring
  `.shoreline/history/` keeps history out of a repository.

## Storage

One file per patch, `.shoreline/history/<root-id>.jsonl`, one JSON record
per line. Ids are 16 random base32 characters, except the root's. Unknown
record types are skipped, so later stages can add some.

| `t`    | Fields                                                                                                        |
| ------ | ------------------------------------------------------------------------------------------------------------- |
| `u`    | `id, p: string[], ts, src, facets: string[], bpm?, bar?, by?, control?: true`                                 |
| `s`    | `id, prev: string \| null, ts, src, u?, by?, stash?: true`                                                    |
| `tag`  | `id, ts, op: 'set' \| 'del', kind: 'label' \| 'star' \| 'scene', name, node?` (a scene's `del` has no `node`) |
| `path` | `id, ts, path` (workspace-relative, `/`-separated)                                                            |

- **Root.** A history starts with a `u` with `p: []` holding the file's disk
  text, and a `path` record. Its id, which names the file, is the first 16
  hex digits of `sha256(path + "\0" + text)`, so two machines opening the
  same file offline converge on one history, and two files with equal text
  do not share one.
- **Loader** (`foldHistory`): parses each line, skipping any that fails to
  parse or validate (a half-written last line); keeps one record per `id`
  (records sharing an id are copies); builds the update DAG from `p` and the
  save DAG from `prev`; folds `path` by LWW and `tag` by LWW keyed by
  `(node, kind, name)` for labels and stars and by `name` for scenes,
  ordering by `(ts, id)`, never by line order. Its result is independent of
  line order and duplication. The store keeps each history's fold until its
  records change.
- **Writer** (`HistoryWriter`): one queue per file, appended in batches
  (every 300 ms, or at once on save, restore and quit) with one
  `fs.promises.appendFile` each. Before the first append it adds a newline
  if the file does not end with one, so a torn line stays a single skipped
  line. It creates `.shoreline/.gitattributes` with the union line when
  missing, and appends the line when the file lacks it. A failed append is
  logged once and tried again every 5 s, its records staying ahead of later
  ones, so a parent is never missing from disk while its child is there.
  `pending(rootId)` lists the records not yet on disk, which reads include.
  Nothing on a run's path awaits the writer.
- **Facets** (`summarizeFacets(parentSrc, src)`): `slotChanges` in
  `src/shared/historySlots.ts`, which the preview's highlights also use,
  pairs the two texts' slots by id (type declarations aside) with their
  `diffSlotFacets`; the summary lists added (`+id`), removed (`−id`) and
  changed slots with labels via `formatFacetLabel`, adding the new text when
  it is under 16 characters; at most 6 entries plus `+N more`. It runs in the
  writer's flush, after the run's result returned; a summary that fails
  leaves the node with none, as it only labels it.

## Data flow

1. **Runs.** The renderer adds `filePath` (absolute, file buffers only; for a
   session run the host-resolved path) to `DslExecuteRequest`.
   `patchSubmission.recordCommit` calls `history.noteSubmitted` with the
   update id, `sourceId`, `filePath` and the sender's peer id,
   `SessionCommits.senderOf(sessionSeq)`. The recorder turns the id into a
   name at once, from the session snapshot (`peerNameIn`: `selfName` for the
   host's own id, else `peers[].name`), so a peer who leaves before the run
   lands keeps its credit.
2. **What plays.** `UpdateLedger.watchPlayed(listener)` calls back whenever
   settling or `revise` changes the played `(sourceId, source)`, with
   `revised` true only for the change a control edit made: `revise` settles
   first, so a run that landed meanwhile is heard as a change of its own.
   `PlayedSubmission` gains `updateId`, the newest run it takes from.
   `clear()` settles before clearing, so a run that landed just before a stop
   is still seen. While runs are pending and someone watches, the ledger
   settles every 250 ms so a landing is heard without a reader.
3. **Recording** (`HistoryRecorder`): on a played change it notes the time
   and the transport's `bpm` and bar, maps `sourceId` to its file, and when
   the source differs from the history's head text it queues a `u` whose
   parent is the head, with the author noted for `updateId`; the new node
   becomes head and sounding. `SYNTH_COMMIT_LIVE_CONTROL` runs
   `applyLiveControl` inside `historyWiring.commitLiveControl`, which calls
   `recorder.controlEdit({ key, senderId }, apply)`: the change the revision
   causes carries the intent's control key (kind, buffer, group and label,
   track key and action, or anchor) and is credited to the peer who made
   the edit (the host relays a guest's edit to its window with the guest's
   id, which the commit that follows within 2 s takes; otherwise this app's
   own id in a session, none solo). A control `u` stays pending and is
   replaced while the next changes carry the same key within 10 s, is
   dropped when they return to its parent's text, and is queued once its
   control rests for 10 s or anything else happens. `codeOnly` edits (a null
   key) record nothing. A stop clears the sounding node. The listener only
   queues work; opening the history and building the record happen after, in
   order, off the run's path.
4. **Saves.** Solo `FS_WRITE_FILE` after a successful write, and the host's
   `onFileSaved` bridge hook (covering guest saves, Save As and promoted
   untitled buffers), call `history.noteSave(absPath, content, senderId)`.
   `hostRpc` passes the RPC's peer id through `saveFile`, `writeFile` and
   `promoteUntitled` to `HostFileStore`, which hands it to the hook; the
   host's own saves default to its own id. The hooks live in
   `sessionHistory.ts` and do nothing unless this app hosts. Each save is an `s` with
   `prev` the save head and `u` the sounding node when its text is `content`.
   A save of a file with no history creates the root first. A save of the
   text an untitled buffer plays (Save As) makes that buffer the file from
   then on, sounding the file's head when it plays the same text, so its
   control edits and waiting runs are recorded before it runs again.
5. **Renames.** Solo `FS_RENAME_FILE`/`FS_MOVE_FILE` and the host's
   `onPathRenamed` call `history.notePathMoved(from, to)`, which remaps the
   `sourceId` → file map at once and queues `HistoryStore.moved`: a `path`
   record for every history under the moved path (a folder move covers its
   files). A file with no history by path (first run, save or panel open)
   is matched by `sha256` of its disk text against each history's latest
   disk save text (root text when unsaved; stashes never count): an orphan
   (its path is gone) is adopted with a `path` record; a match whose path
   still exists makes the file a copy, which gets a fresh history even when
   an older orphan also matches, as does a file holding blank text or the
   default patch. Matches run one at a time, so two new files never adopt
   one orphan. Hashes are worked out when first matched. A `path` record is
   stamped after the path it replaces (`HistoryContents.pathRecord`), so a
   rename right after a history's creation wins its LWW fold. A played
   change resolves its file when the ledger reports it, so a run waiting
   across a rename lands in the renamed file's history.
6. **Heads.** Loading a history picks its update head as the tip whose text
   equals the file's disk text, else the newest tip by `(ts, id)`, and its
   save head likewise among save tips. Restore sets the save head, and makes
   the restored update what the next run submitted after the restore
   follows (`recorder.branchFrom`); until that run lands, control edits and
   runs already waiting follow what plays.
7. **Reading.** IPC `HISTORY_GET(filePath)` returns a `HistoryView`: rows
   without source text (id, kind, parents or prev, ts, bpm, bar, by, facets,
   labels, star, scenes, linked update, control, stash) plus `sounding`,
   `head` and `saveHead`; the records still queued and the pending control
   update are included, so the sounding node always has a row. Rows come in
   no order: the renderer orders each view with `newestFirst`
   (`src/shared/historyOrder.ts`), newest first by `(ts, id)` except that a
   row always lists before the rows it follows (parents, prev, and for the
   Tagged view a save's linked update), since a root is stamped when it is
   created, after the run that created it was captured. The wire types are
   zod schemas in `src/shared/historySchemas.ts`, the guest's RPC client and
   the IPC handlers validating with them. `HISTORY_SOURCE(filePath, id)` returns one
   node's text. `HISTORY_TAG(filePath, TagEdit)` writes one record (two for
   a label rename: `del` then `set`) after checking the node exists, its
   `ts` kept increasing within the process so two quick edits fold in
   order. `HISTORY_RESTORE(filePath, id, bufferText | null)` writes the
   buffer's unsaved text as a stash `s` (`prev` the save head) unless it is
   what sounds, decided on the recorder's queue, sets the heads
   (`restoredHeads`: an update heads the update DAG and the newest disk
   save of its text the spine; a save heads the spine and its linked
   update, else the newest update playing its text; a head with no match
   stays), flushes, and returns the node's text. Every call runs on the
   recorder's queue (`withStore`, Restore settling a pending control update
   first), in order with recording. `HISTORY_ON_CHANGE(filePath)` fires
   after each append. A guest's main sends `GET` and `SOURCE` as RPCs
   (`historyGet { path }`, `historySource { path, id }`, workspace-relative
   paths the host normalizes, refusing `.shoreline`) to the host, which
   answers from `SessionHostBridge.history`; it refuses the writes, and the
   host has no write RPC. After each append the host broadcasts a
   `historyChanged { path }` control message, which a guest's main turns
   into its own `HISTORY_ON_CHANGE`, so a guest's panel refetches exactly as
   the host's does. While this app is a session guest (connecting or
   connected), the recorder records into no store at all.

## Modules

- `src/main/history/historyRecords.ts`: record types, zod schemas, `parseLines`,
  `serialize`, `newId`, `rootIdOf`.
- `historyFold.ts`: `foldHistory` (DAGs, tips, LWW tags and path).
- `historyWriter.ts`: batched append, newline repair, `.gitattributes`; it
  reports each append's size before and after, so the store knows whether
  another writer appended meanwhile.
- `historyFiles.ts`: reading a patch's text and a history file, file stamps.
- `historyStore.ts`: one per workspace root; scans `.shoreline/history` in the
  background, indexes path → root id and each history's newest path and
  content hash (`HistoryContents`), loads and caches each history's records
  (read again when another writer appended), keeps each `PatchHistory`'s
  update and save heads, follows moves (`moved`), adopts renamed files, and
  hands out folds (`read`); `onChanged` reports each append.
- `historyControls.ts`: `controlKeyOf(intent)`, null for code-only edits.
- `historyRenames.ts`: `movedPath`/`movedFile`, `HistoryContents`,
  `findRenamed`.
- `historyView.ts`: `historyViewOf` (rows, order), `sourceOf`,
  `restoredHeads`, `tagRecordsOf`.
- `historyAccess.ts`: `HistoryReader`, `HistoryAccess`, `localHistory`
  (view, source, tag, restore over the recorder's queue).
- `sessionHistory.ts`: `peerNameIn`, `hostHistoryHooks` (the host's save,
  rename and history-read bridge hooks).
- `historyFacets.ts`: `summarizeFacets`.
- `historyRecorder.ts` (types in `historyRecorderTypes.ts`): the ledger
  watch, author and path maps, control coalescing, saves, restore branches.
- `playedText.ts`: the `src` an update keeps. A slot run that holds slots
  back (every session run) reports its committed slots assembled, without
  the buffer's comments, blank lines or trailing newline; while every slot
  of the run's buffer text (`editorSource ?? source`) plays as written, the
  update keeps that buffer text instead, so a save of it links the update.
- `historyWiring.ts`: `createHistoryWiring`, everything `app.ts` needs: the
  recorder, the store per workspace root, pausing on a session guest, the
  guest run gate, live control credit, the session bridge hooks and change
  broadcast, IPC registration.
- `historyIpc.ts`: registers the `HISTORY_*` handlers with app.ts's
  `registerIPCHandler`, validating arguments with zod, choosing the local
  histories or the guest RPC client.
- `src/main/session/guestHistoryClient.ts`; `hostRpc.ts` gains the two
  read responders; `protocolSchemas.ts` their param schemas.
- `src/shared/historyTypes.ts`: `HistoryView`, `HistoryRow`, `TagEdit`;
  `src/shared/historyIpc.ts`: `HISTORY_CHANNELS` and their handler types,
  spread into `ipcTypes.ts`; `src/preload/historyApi.ts`:
  `electronAPI.history` (`get`, `source`, `tag`, `restore`, `onChange`).
- `sessionManager.ts` gains `sendHostRpc` and `notifyHistoryChanged`;
  `SessionHostBridge` gains `history`, `onHistoryChanged`, and a `senderId`
  on `onFileSaved` and `onControlApply`.
- `updateLedger.ts`: `watchPlayed` (with `revised`), its 250 ms settling
  while runs wait, `PlayedSubmission.updateId`, settle in `clear`.
  `sessionCommits.ts`: keeps each run's sender, `senderOf`. `app.ts`: builds
  the wiring, calls the save and rename hooks, flushes on quit.
- Renderer, `src/renderer/history/`: `HistoryPanel.tsx` + `.css` (view
  switcher, rows, empty states; the chosen view kept in `localStorage`),
  `RowRails.tsx` (one row's SVG slice of the rails and its marker, lines in
  percentages of the row's height so rows of any height join),
  `HistoryRowMenu.tsx` (star, label add/rename/remove, scene name/remove,
  hidden for guests), `historyRails.ts` (pure lane layout of a DAG: newest
  first by `(ts, id)` but never above a node that follows it; a node takes
  the leftmost lane waiting for it, so lanes never exceed tips plus further
  parents), `historyViews.ts` (the rows each view shows: Saves over `prev`,
  All Updates over `p`, Tagged flat; a save is sounding when its linked
  update is), `historyTarget.ts` (the active buffer: none, untitled, outside
  the workspace, or a file), `useHistory.ts` (fetch, and refetch on
  `HISTORY_ON_CHANGE`), `HistoryContent.tsx` (the tab's content for
  `App.tsx`; the sidebar
  mounts it only while the tab shows, so a hidden panel fetches nothing),
  `historyPreviewStore.ts` (the node shown over the editor; a row click
  fetches its text with `HISTORY_SOURCE` and only the newest click shows,
  its row marked in the panel), `HistoryPreview.tsx` (mounted in
  `App.tsx`'s editor pane beside the patch editor: an overlay editor,
  read-only, model from `acquireExampleModel` so it gets colours and hovers
  but no run state; a banner with the node's kind, time, author and facets
  (`RowSummary.tsx`, `historyFormat.ts`, shared with the rows), **Restore**
  for all but guests, and Close; `shoreline.closePanel` (`Esc`) or Close
  closes it and focuses the live editor; it closes itself when the editor
  shows another buffer, and re-diffs as the live buffer is edited),
  `historyPreviewDecorations.ts` (`diffSlotFacets` from each of the live
  buffer's slots to the node's, laid out with `layoutDirtyHighlights` in the
  `--unclaimed` tone; slots only the node has whole with
  `.shoreline-slot-diff-updated`; slots only the buffer has as
  `.shoreline-dirty-removed--unclaimed` markers at the end of the nearest
  earlier slot both keep, or at the top), `restoreNode.ts` (sends the
  buffer's text unless it is the buffer's `savedContent`, again while the
  text changed during the round trip, so typing meanwhile is kept too; then
  one `pushEditOperations` between two stack elements replacing the model
  text, so one undo reverts it). Run keybindings are
  window-level and dispatch editor commands only to the live editor, so
  they keep acting on the live buffer while the preview has the focus.
  `Sidebar.tsx` gains the `history` tab. Colours come from
  `tokens.css`: rails `--palette-*` mixed toward `--text-secondary` at
  40 %, the sounding marker `--palette-teal`, saves `--palette-sky`, stars
  `--palette-gold`.
- `src/renderer/docs/guide/history.mdx` and its `chapterList.ts` entry.

## Invariants

- History files are append-only; no record is ever edited or removed.
- The fold of any permutation, duplication or union merge of a file's lines
  equals the fold of its distinct records.
- A run, a control edit or a save never waits on history I/O or parsing; a
  history write error is logged and retried, never surfaced as a run
  failure.
- Exactly one `u` per distinct change in what plays per history, coalesced
  controls aside; `u.src` is always text the engine played.
- Only the host (or a solo app) writes; guests never touch history files.
- No audio-thread or engine change.

## Edge cases

- **Peers joining** read the host's history at once; they never record.
  **Leaving**: a leaver's queued runs still land and are recorded under the
  name noted at submission. Session end: the host keeps recording solo.
- **Concurrency.** Two processes appending to one file (a second machine via
  a sync folder) may interleave whole batches; the loader does not care. The
  store re-reads a file whose size or mtime changed before folding it.
- **Broken code.** A run holding broken slots records the assembled text that
  plays; the broken text reaches history only through a save.
- **Renames** while runs wait: the `sourceId` → file map follows the rename,
  so the landing run lands in the renamed file's history.
- **Stop / restart, engine reset**: no node; replaying the head's text marks
  it sounding again without a new node.
- **Tempo changes** are ordinary source changes; each node carries the bpm it
  landed at.
- **Cancelled runs**, superseded queued runs, failed compiles: no node. A slot
  run that fires some slots records what plays after them.
- **Restore during a waiting run**: the run, submitted before the restore,
  follows what plays when it lands; the first run submitted after the
  restore follows the restored node.
- **Git merge** leaves two tips; heads follow rule 6. A merged file whose text
  matches neither tip gets its next node under the chosen head (no
  two-parent nodes this stage).
- **Deleted file**: its history stays, an orphan until a file with its text
  appears.

## What this deletes

Nothing: no existing code records or browses patch history.

## Tests

- `historyRecords.test.ts`: round trip, torn and garbage lines skipped,
  unknown `t` skipped, root id stable.
- `historyFold.fuzz.test.ts` (fast-check, `SHORELINE_FUZZ_RUNS`/`SEED`): random
  records split across two "machines", each shuffled and duplicated, union
  merged; the fold equals the fold of the distinct set, and tags and path
  equal a LWW model.
- `historyWriter.test.ts` (temp dir): batching, newline repair after a torn
  line, `.gitattributes` created or completed once, flush ordering, a failed
  append retried ahead of later records, pending records.
- `historyRecorderCases.test.ts`: a run landing during a control edit is its
  own node, control credit, Save As of an untitled buffer, a failing facet
  summary. `historyRestore.test.ts`: restore while another node plays, a
  waiting run across a restore, the pending control update listed and never
  stashed. `historyWiring.test.ts`: the guest run gate, change broadcasts,
  control credit. `guestHistoryChanged.test.ts`, `updateLedgerWatch.test.ts`.
- `historyRecorder.fuzz.test.ts`: random whole and slot runs, outcomes in any
  allowed order, control edits on two keys, stops, saves and restores against
  a real `UpdateLedger` over the fake synth in `updateLedgerFixture.ts`; the
  written `u` sequence equals a model (one per played change, coalesced
  controls, parents follow head, no cancelled run), and every `s.u` text
  equals its save.
- `historyRenames.test.ts`: file and folder moves, a run landing after its
  file moved, external rename adopted, copy when the old path exists (even
  with an older orphan matching), generic text never adopted, deleted then
  reappearing, one orphan adopted once.
- `historyIpc.test.ts`: view and source, tags (star, label rename, scene
  move, refusals), restore with and without a stash, guest routing.
- `historyView.test.ts`: rows and heads, `restoredHeads`, `tagRecordsOf`;
  `historyViews.test.ts`: the Tagged order under clock skew.
- `sessionCommits.test.ts` and `slotRuns.test.ts`: `senderOf`, and each
  session run's sender reaching `noteSubmitted`.
- `historyFacets.test.ts`: added, removed, modified and structural slots.
- `hostHistoryRpc.test.ts` (`sessionSim` for the run, a swarmless
  `HostSession` with its real RPC responders): the host records a guest's
  run and saves (plain and promoted untitled) under its name and follows a
  guest's rename; a guest reads views and sources; guest writes refused.
- Renderer: `historyRails.fuzz.test.ts` (each edge joins its rows' lanes
  and every crossing line belongs to an edge, lanes never exceed tips, the
  layout depends only on the node set), `historyTarget.test.ts`, `HistoryPanel.test.tsx` (views, markers, tag
  menu, row click opening the preview), `HistoryPreview.test.tsx` (banner,
  Esc and Close return focus, the live model never changes, no Restore for
  guests, closes on a buffer switch), `historyPreviewDecorations.test.ts`,
  `restoreNode.test.ts` (sends unsaved text, again after typing during
  the round trip; one undo step).
- `guide.test.ts` covers the new chapter. Each new file runs under 2 s.

## Open questions (defaults chosen)

1. Root id hashes path and text (not text alone), so equal templates do not
   share a history.
2. Facet summaries name facets and short new values only; old values need the
   parent's spans and wait for a later stage.
3. Guests are read-only; host-proxied tagging can come with stage 4's pads.
4. No size cap, pruning or delta encoding; a long jam's file grows with full
   sources until a later stage adds keyframes.
5. Control coalescing window: 10 s between edits of one control.
6. One **Restore** action; "branch here" is what it does when the node is not
   the head.
7. A stash is an `s` with `stash: true`, not a disk save; it joins the save
   spine so the Saves view shows it.
8. No setting to turn recording off; ignoring the folder in git is the opt-out.
9. Changelog: one `New` entry for History.
