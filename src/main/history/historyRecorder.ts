import type { PlayedSubmission } from '../committedSlots';
import { withFacetSummary } from './historyFacets';
import { newId, type UpdateRecord } from './historyRecords';
import {
    CONTROL_WINDOW_MS,
    type ControlEdit,
    type HeadNode,
    type Heard,
    type HistoryRecorderDeps,
    type PendingControl,
    type RecordedHistory,
    type RecorderStore,
    type SubmittedRunOrigin,
} from './historyRecorderTypes';
import { movedFile } from './historyRenames';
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
    /** Who sent each run still to land, and the buffer text it was run from. */
    private readonly runs = new Map<
        number,
        { author?: string; text?: string }
    >();
    private heardNode: { history: PatchHistory; node: HeadNode } | null = null;
    private pending: PendingControl | null = null;
    /** The control edit being applied. */
    private control: Heard['control'];
    private lastSubmitted = 0;
    /** Restored nodes the next run of each history follows, once a run submitted after `after` lands. */
    private readonly branches = new WeakMap<
        PatchHistory,
        { node: HeadNode; after: number }
    >();
    private work: Promise<void> = Promise.resolve();

    constructor(private readonly deps: HistoryRecorderDeps) {
        deps.playedRuns.watchPlayed((played, revised) => {
            const heard: Heard = {
                ts: Date.now(),
                ...deps.transport(),
                ...(revised && this.control ? { control: this.control } : {}),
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
        const author = this.authorOf(origin.senderId);
        this.runs.set(updateId, {
            ...(author === undefined ? {} : { author }),
            ...(origin.bufferText === undefined
                ? {}
                : { text: origin.bufferText }),
        });
    }

    /** Applies live control `edit`, crediting the change in what plays it causes to it. */
    controlEdit<T>(edit: ControlEdit, apply: () => T): T {
        const outer = this.control;
        const author = this.authorOf(edit.senderId);
        this.control = { key: edit.key, ...(author ? { author } : {}) };
        try {
            return apply();
        } finally {
            this.control = outer;
        }
    }

    /** Records a save of `content` to the patch file at `absPath`, by session peer `senderId`. */
    noteSave(absPath: string, content: string, senderId?: string): void {
        const ts = Date.now();
        const author = this.authorOf(senderId);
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
                    ? playing.node.id
                    : undefined;
            const id = newId();
            store.append(history, {
                id,
                prev: history.saveHead,
                src: content,
                t: 's',
                ts,
                ...(linked ? { u: linked } : {}),
                ...(author ? { by: author } : {}),
            });
            history.saveHead = id;
            void store.flush();
        });
    }

    /**
     * Notes that untitled buffer `sourceId` was just saved as the patch file
     * at `absPath`: its runs, the one playing and those waiting included,
     * belong to that file's history.
     */
    noteUntitledSaved(sourceId: string, absPath: string): void {
        if (!this.files.has(sourceId)) {
            return;
        }
        this.files.set(sourceId, absPath);
        const played = this.deps.playedRuns.played();
        if (played?.sourceId === sourceId) {
            const heard: Heard = { ts: Date.now(), ...this.deps.transport() };
            this.enqueue(() => this.notePlayed(played, absPath, heard));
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
     * Makes `node` what the next run of `history` follows, once a run
     * submitted from now on lands; until then changes in what plays follow
     * what plays.
     */
    branchFrom(history: PatchHistory, node: HeadNode): void {
        this.branches.set(history, { after: this.lastSubmitted, node });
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

    private authorOf(senderId: string | undefined): string | undefined {
        return senderId === undefined
            ? undefined
            : this.deps.peerName?.(senderId);
    }

    private async notePlayed(
        played: PlayedSubmission | null,
        file: string | null,
        heard: Heard,
    ): Promise<void> {
        const { control, ts } = heard;
        if (control?.key === null) {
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
        const run = this.runs.get(played.updateId);
        const source = playedText(played, run?.text);
        const pending = this.pending;
        if (
            pending?.history === history &&
            pending.key === control?.key &&
            ts - pending.lastTs <= CONTROL_WINDOW_MS
        ) {
            this.coalesce(pending, source, heard);
            return;
        }
        this.commitPending();
        const branch = this.branches.get(history);
        if (branch && !control && played.updateId > branch.after) {
            this.branches.delete(history);
            history.updateHead = branch.node;
        }
        const head = history.updateHead;
        if (head?.src === source) {
            this.sounding = { history, node: head };
            return;
        }
        const author = control ? control.author : run?.author;
        const node: UpdateRecord = {
            bar: heard.bar,
            bpm: heard.bpm,
            facets: [],
            id: newId(),
            p: head ? [head.id] : [],
            src: source,
            t: 'u',
            ts,
            ...(author ? { by: author } : {}),
            ...(control ? { control: true } : {}),
        };
        this.advance(history, node);
        if (!control) {
            this.queue(store, history, node, head);
            return;
        }
        this.pending = {
            history,
            key: control.key,
            lastTs: ts,
            node,
            parent: head,
        };
        this.armCommit(this.pending);
    }

    /** Makes `node` the head of `history` and what sounds. */
    private advance(history: PatchHistory, node: HeadNode): void {
        const head = { id: node.id, src: node.src };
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
        const { bar, bpm, control, ts } = heard;
        pending.node = {
            ...pending.node,
            bar,
            bpm,
            src: source,
            ts,
            ...(control?.author ? { by: control.author } : {}),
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
