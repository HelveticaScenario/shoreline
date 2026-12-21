import type { PlayedSubmission } from '../committedSlots';
import { withFacetSummary } from './historyFacets';
import {
    newId,
    stampAfter,
    type SaveRecord,
    type UpdateRecord,
} from './historyRecords';
import {
    type Branch,
    CONTROL_WINDOW_MS,
    type Heard,
    type HistoryRecorderDeps,
    type PendingControl,
    type RecordedHistory,
    type RecorderStore,
    type Restore,
    type SubmittedRunOrigin,
} from './historyRecorderTypes';
import { movedFile } from './historyRenames';
import { headOf, type HeadNode } from './historyHeads';
import type { PatchHistory } from './historyStore';
import { playedText } from './playedText';

/**
 * Records each patch's history as the engine plays it: an update whenever
 * what plays changes from the history's head, and a save on every save. Work
 * runs in order after the event that caused it, off the run's path; nothing
 * a run, control edit or save does waits on it.
 */
export class HistoryRecorder {
    private store: RecorderStore | null = null;
    /** The patch file of each buffer, by source id; null for an untitled buffer. */
    private readonly files = new Map<string, string | null>();
    /** The buffer text each run still to land was run from. */
    private readonly runs = new Map<number, string>();
    private heardNode: { history: PatchHistory; node: HeadNode } | null = null;
    private pending: PendingControl | null = null;
    /** The control being edited, as `controlEdit` is given it. */
    private control: Heard['control'];
    private lastSubmitted = 0;
    /** Restored nodes the next run of each history follows, once a run submitted after `after` lands. */
    private readonly branches = new WeakMap<PatchHistory, Branch>();
    /** Restores of each history that can still be undone, oldest first. */
    private readonly restores = new WeakMap<PatchHistory, Restore[]>();
    private work: Promise<void> = Promise.resolve();

    constructor(private readonly deps: HistoryRecorderDeps) {
        deps.playedRuns.watchPlayed((played, revised) => {
            const heard: Heard = {
                ts: Date.now(),
                ...deps.transport(),
                ...(revised ? { control: this.control } : {}),
            };
            const file = played?.sourceId
                ? (this.files.get(played.sourceId) ?? null)
                : null;
            this.enqueue(() => this.notePlayed(played, file, heard));
        });
    }

    /** Records into `store`'s histories from now on, or nowhere. */
    setStore(store: RecorderStore | null): void {
        this.enqueue(() => {
            this.commitPending();
            void this.store?.flush();
            this.store = store;
            this.heardNode = null;
        });
    }

    /** Notes where run `updateId`, which the engine just took, came from. */
    noteSubmitted(updateId: number, origin: SubmittedRunOrigin): void {
        this.lastSubmitted = Math.max(this.lastSubmitted, updateId);
        if (origin.sourceId !== null) {
            this.files.set(origin.sourceId, origin.filePath ?? null);
        }
        if (origin.bufferText !== undefined) {
            this.runs.set(updateId, origin.bufferText);
        }
    }

    /**
     * Applies a live edit of the control `key` names (`controlKeyOf`), or one
     * that leaves audio alone when it is null.
     */
    controlEdit<T>(key: string | null, apply: () => T): T {
        const outer = this.control;
        this.control = key;
        try {
            return apply();
        } finally {
            this.control = outer;
        }
    }

    /** Records a save of `content` to the patch file at `absPath`. */
    noteSave(absPath: string, content: string): void {
        const ts = Date.now();
        this.enqueue(async () => {
            const store = this.store;
            const history = await store?.open(absPath);
            if (!store || !history || store !== this.store) {
                return;
            }
            this.commitPending();
            const playing = this.sounding;
            const linked =
                playing?.history === history && playing.node.src === content
                    ? playing.node
                    : null;
            const save: SaveRecord = {
                id: newId(),
                prev: history.saveHead?.id ?? null,
                src: content,
                t: 's',
                ts: stampAfter(ts, history.saveHead, linked),
                ...(linked ? { u: linked.id } : {}),
            };
            store.append(history, save);
            history.saveHead = headOf(save);
            void store.flush();
        });
    }

    /**
     * Notes that untitled buffer `sourceId` was just saved as the patch file
     * at `absPath`: its runs, the one playing and those waiting included,
     * belong to that file's history.
     */
    noteUntitledSaved(sourceId: string, absPath: string): void {
        // An id whose buffer has a file belongs to that file: a new untitled
        // buffer takes the lowest id no open buffer has, and has not run.
        if (this.files.get(sourceId) !== null) {
            return;
        }
        this.files.set(sourceId, absPath);
        const played = this.deps.playedRuns.played();
        if (played?.sourceId === sourceId) {
            const heard: Heard = { ts: Date.now(), ...this.deps.transport() };
            this.enqueue(() => this.notePlayed(played, absPath, heard));
        }
    }

    /** Notes that buffer `sourceId` closed: a new untitled buffer may take its id. */
    noteUntitledClosed(sourceId: string): void {
        if (this.files.get(sourceId) === null) {
            this.files.delete(sourceId);
        }
    }

    /**
     * Notes that the file or folder at `fromAbs` moved to `toAbs`: runs of
     * buffers under it, even those already waiting, land in the moved files'
     * histories.
     */
    notePathMoved(fromAbs: string, toAbs: string): void {
        for (const [sourceId, file] of this.files) {
            const moved =
                file === null ? null : movedFile(file, fromAbs, toAbs);
            if (moved !== null) {
                this.files.set(sourceId, moved);
            }
        }
        this.enqueue(async () => {
            await this.store?.moved(fromAbs, toAbs);
        });
    }

    /**
     * Makes `heads`, of restored node `id`, what the next run and save of
     * `history` follow. The run is one submitted from now on; until it lands,
     * changes in what plays follow what plays.
     */
    restore(
        history: PatchHistory,
        id: string,
        { save, update }: { save?: HeadNode; update?: HeadNode },
    ): void {
        const branch = update && {
            after: this.lastSubmitted,
            node: headOf(update),
        };
        const saveHead = save && headOf(save);
        const restores = this.restores.get(history) ?? [];
        this.restores.set(history, restores);
        restores.push({
            before: {
                branch: this.branches.get(history),
                saveHead: history.saveHead,
            },
            branch,
            id,
            saveHead,
        });
        if (branch) {
            this.branches.set(history, branch);
        }
        if (saveHead) {
            history.saveHead = saveHead;
        }
    }

    /**
     * Takes back the last restore of node `id`, and any after it. A run or
     * save made since keeps its place, and the next one follows it.
     */
    undoRestore(history: PatchHistory, id: string): void {
        const restores = this.restores.get(history) ?? [];
        const at = restores.findLastIndex((restore) => restore.id === id);
        if (at === -1) {
            return;
        }
        const undone = restores.splice(at);
        const { before } = undone[0];
        const branch = this.branches.get(history);
        if (branch && undone.some((restore) => restore.branch === branch)) {
            if (before.branch) {
                this.branches.set(history, before.branch);
            } else {
                this.branches.delete(history);
            }
        }
        const { saveHead } = history;
        if (saveHead && undone.some((r) => r.saveHead === saveHead)) {
            history.saveHead = before.saveHead;
        }
    }

    /** The update the engine plays now and its history, or null when it plays none. */
    private get sounding() {
        return this.heardNode;
    }

    /** Tells the store's listeners of a history whose playing update changed, as no record says so. */
    private set sounding(
        next: { history: PatchHistory; node: HeadNode } | null,
    ) {
        const last = this.heardNode;
        this.heardNode = next;
        if (last?.node.id === next?.node.id) {
            return;
        }
        for (const history of new Set([last?.history, next?.history])) {
            if (history) {
                this.store?.changed(history);
            }
        }
    }

    /** The update of `history` the engine plays now, or null when it plays none of it. */
    soundingIn(history: PatchHistory): HeadNode | null {
        return this.sounding?.history === history ? this.sounding.node : null;
    }

    /** The history of the patch file at `filePath` as recorded so far, in order with recording. */
    async read(filePath: string): Promise<RecordedHistory | null> {
        const read = await this.withStore((store) =>
            this.recorded(store, filePath),
        );
        return read ?? null;
    }

    /** The history of the patch file at `filePath` in `store` as recorded so far, for a `withStore` task. */
    async recorded(
        store: RecorderStore,
        filePath: string,
    ): Promise<RecordedHistory | null> {
        const opened = await store.read(filePath, (history) =>
            this.pending?.history === history
                ? [this.withFacets(this.pending.node, this.pending.parent)]
                : [],
        );
        if (!opened) {
            return null;
        }
        const { history } = opened;
        return {
            ...opened,
            head:
                this.branches.get(history)?.node.id ??
                history.updateHead?.id ??
                null,
            sounding: this.soundingIn(history),
        };
    }

    /**
     * Runs `task` on the histories recorded into, in order with recording;
     * null while there are none. A `settle` task first writes the pending
     * control update, so the heads it sets stay set.
     */
    withStore<T>(
        task: (store: RecorderStore) => Promise<T>,
        settle = false,
    ): Promise<T | null> {
        return this.run(async () => {
            if (settle) {
                this.commitPending();
            }
            return this.store ? task(this.store) : null;
        });
    }

    /** Writes everything recorded so far. */
    async flush(): Promise<void> {
        // Hears of a run that landed since what plays was last read.
        this.deps.playedRuns.played();
        this.enqueue(() => this.commitPending());
        await this.work;
        await this.store?.flush();
    }

    /** Runs `task` after every earlier one; a failure is logged and rejects only its caller. */
    private run<T>(task: () => T | Promise<T>): Promise<T> {
        const result = this.work.then(task);
        this.work = result.then(
            () => {},
            (error: unknown) => {
                console.warn('History recording failed:', error);
            },
        );
        return result;
    }

    private enqueue(task: () => void | Promise<void>): void {
        this.run(task).catch(() => {});
    }

    private async notePlayed(
        played: PlayedSubmission | null,
        file: string | null,
        heard: Heard,
    ): Promise<void> {
        const { control, ts } = heard;
        if (control === null) {
            return;
        }
        const store = this.store;
        const history = file ? await store?.open(file) : null;
        if (store !== this.store) {
            return;
        }
        for (const id of this.runs.keys()) {
            if (played && id < played.updateId) {
                this.runs.delete(id);
            }
        }
        if (!played || !store || !history) {
            this.commitPending();
            this.sounding = null;
            return;
        }
        const source = playedText(played, this.runs.get(played.updateId));
        const pending = this.pending;
        if (
            pending?.history === history &&
            pending.key === control &&
            ts - pending.lastTs <= CONTROL_WINDOW_MS
        ) {
            this.coalesce(pending, source, heard);
            return;
        }
        this.commitPending();
        const branch = this.branches.get(history);
        if (branch && control === undefined && played.updateId > branch.after) {
            this.branches.delete(history);
            history.updateHead = branch.node;
        }
        const head = history.updateHead;
        if (head?.src === source) {
            this.sounding = { history, node: head };
            return;
        }
        const node: UpdateRecord = {
            bar: heard.bar,
            bpm: heard.bpm,
            facets: [],
            id: newId(),
            prev: head?.id ?? null,
            src: source,
            t: 'u',
            ts: stampAfter(ts, head),
            ...(control === undefined ? {} : { control: true }),
        };
        this.advance(history, node);
        if (control === undefined) {
            this.queue(store, history, node, head);
            return;
        }
        this.pending = {
            history,
            key: control,
            lastTs: ts,
            node,
            parent: head,
        };
        this.armCommit(this.pending);
    }

    /** Makes `node` the head of `history` and what sounds. */
    private advance(history: PatchHistory, node: HeadNode): void {
        const head = headOf(node);
        history.updateHead = head;
        this.sounding = { history, node: head };
    }

    /** Folds a further edit of the pending control into its update. */
    private coalesce(pending: PendingControl, source: string, heard: Heard) {
        clearTimeout(pending.timer);
        if (source === pending.parent?.src) {
            this.pending = null;
            pending.history.updateHead = pending.parent;
            this.sounding = { history: pending.history, node: pending.parent };
            return;
        }
        const { bar, bpm, ts } = heard;
        pending.node = {
            ...pending.node,
            bar,
            bpm,
            src: source,
            ts: stampAfter(ts, pending.parent),
        };
        pending.lastTs = ts;
        this.armCommit(pending);
        this.advance(pending.history, pending.node);
    }

    /** Queues `pending` once its control rests for the window. */
    private armCommit(pending: PendingControl): void {
        const timer = setTimeout(
            () =>
                this.enqueue(() => {
                    if (this.pending === pending && pending.timer === timer) {
                        this.commitPending();
                    }
                }),
            CONTROL_WINDOW_MS,
        );
        pending.timer = timer;
    }

    private commitPending(): void {
        const pending = this.pending;
        if (!pending) {
            return;
        }
        this.pending = null;
        clearTimeout(pending.timer);
        if (this.store) {
            this.queue(
                this.store,
                pending.history,
                pending.node,
                pending.parent,
            );
        }
    }

    /** Queues `node`; its facet summary is worked out when it is written. */
    private queue(
        store: RecorderStore,
        history: PatchHistory,
        node: UpdateRecord,
        parent: HeadNode | null,
    ): void {
        store.append(history, () => this.withFacets(node, parent));
    }

    private withFacets(node: UpdateRecord, parent: HeadNode | null) {
        return withFacetSummary(
            node,
            parent?.src ?? null,
            this.deps.resolveParamName,
        );
    }
}
