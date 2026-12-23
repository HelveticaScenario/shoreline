import type { StarResult } from '../../shared/historyTypes';
import { isSamePath } from '../../shared/sessionPaths';
import type { PlayedSubmission } from '../committedSlots';
import { withFacetSummary } from './historyFacets';
import { tagRecord, type HistoryFold } from './historyFold';
import { newId, stampAfter, type UpdateRecord } from './historyRecords';
import {
    CONTROL_WINDOW_MS,
    type ControlEdit,
    type Heard,
    type HistoryRecorderDeps,
    type PendingControl,
    type RecordedHistory,
    type RecorderStore,
    type StartingRun,
    type Restore,
    type SubmittedRunOrigin,
    type WaitingRun,
} from './historyRecorderTypes';
import { movedFile } from './historyRenames';
import { headOf, type HeadNode } from './historyHeads';
import type { PatchHistory } from './historyStore';
import { playedText } from './playedText';

/**
 * Records each patch's history as the engine plays it: an update whenever
 * what plays changes from the history's head. Work runs in order after the
 * event that caused it, off the run's path; nothing a run or control edit
 * does waits on it.
 */
export class HistoryRecorder {
    private store: RecorderStore | null = null;
    /** The patch file of each buffer, by source id; an untitled buffer's id stands for its file. */
    private readonly files = new Map<string, string>();
    private readonly runs = new Map<number, WaitingRun>();
    private starting: StartingRun | null = null;
    private readonly submissionWaits = new Set<() => void>();
    /** The run held for its bar that gets a star once it plays. */
    private starred: { updateId: number; by: string | undefined } | null = null;
    private heardNode: { history: PatchHistory; node: HeadNode } | null = null;
    private pending: PendingControl | null = null;
    /** The control edit being applied. */
    private control: ControlEdit | undefined;
    private lastSubmitted = 0;
    /** Restores of each history that a run may still follow, oldest first. */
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
            // The buffer may have been saved or moved since the run started.
            this.files.set(
                origin.sourceId,
                this.starting?.sourceId === origin.sourceId
                    ? this.starting.file
                    : (origin.filePath ?? origin.sourceId),
            );
        }
        for (const taken of this.submissionWaits) {
            taken();
        }
        const { bufferText, senderId } = origin;
        this.runs.set(updateId, {
            bufferText,
            by:
                senderId === undefined
                    ? undefined
                    : this.deps.peerName?.(senderId),
        });
    }

    /**
     * Notes that `run`, of the patch at `file` in buffer `sourceId`, is on its
     * way to the engine.
     */
    noteStarting(
        file: string,
        run: Promise<unknown>,
        sourceId: string | null = null,
    ): void {
        const starting: StartingRun = {
            file,
            settled: run
                .catch(() => {})
                .then(() => {
                    if (this.starting === starting) {
                        this.starting = null;
                    }
                }),
            sourceId,
        };
        this.starting = starting;
    }

    /** Settles once the engine takes a run, or after `ms` without one. */
    nextSubmission(ms: number): Promise<void> {
        return new Promise((resolve) => {
            const done = () => {
                clearTimeout(timer);
                this.submissionWaits.delete(done);
                resolve();
            };
            const timer = setTimeout(done, ms);
            this.submissionWaits.add(done);
        });
    }

    /** Applies live control edit `edit`. */
    controlEdit<T>(edit: ControlEdit, apply: () => T): T {
        const outer = this.control;
        this.control = edit;
        try {
            return apply();
        } finally {
            this.control = outer;
        }
    }

    /**
     * Stars what the patch at `file`, whose buffer holds `bufferText`, plays:
     * the run on its way once it lands, or else the update the next run would
     * follow. A run that is cancelled takes its star with it.
     */
    async star(
        file: string,
        bufferText: string,
        by: string | undefined,
    ): Promise<StarResult> {
        while (this.starting && isSamePath(this.starting.file, file)) {
            await this.starting.settled;
        }
        // Hears of a run that landed since what plays was last read.
        this.deps.playedRuns.check();
        const waiting = this.deps.playedRuns.waiting();
        const waitingFile =
            waiting?.sourceId && this.files.get(waiting.sourceId);
        if (waiting && waitingFile && isSamePath(waitingFile, file)) {
            const { updateId } = waiting;
            this.starred = { by, updateId };
            const run = this.runs.get(updateId);
            return {
                star: 'waiting',
                unplayed: playedText(waiting, run?.bufferText) !== bufferText,
            };
        }
        const ts = Date.now();
        const starred = await this.withStore(async (store) => {
            const recorded = await this.recorded(store, file);
            if (!recorded?.head) {
                return null;
            }
            const { fold, head, history } = recorded;
            this.starUpdate(store, history, fold, head, ts, by);
            await store.flush();
            return head;
        }, true);
        return starred
            ? { star: 'set', unplayed: starred.src !== bufferText }
            : { star: 'none', unplayed: false };
    }

    /**
     * Notes that untitled buffer `sourceId` was just saved as the patch file
     * at `absPath`: its runs, the one playing and those waiting included,
     * belong to that file's history.
     */
    noteUntitledSaved(sourceId: string, absPath: string): void {
        // An id whose buffer has a file belongs to that file: a new untitled
        // buffer takes the lowest id no open buffer has, and has not run.
        if (this.files.get(sourceId) === sourceId) {
            this.files.set(sourceId, absPath);
        }
        if (this.starting?.file === sourceId) {
            this.starting.file = absPath;
        }
        this.enqueue(async () => {
            // A held control edit is written into the file with the rest.
            this.commitPending();
            await this.store?.savedAs(sourceId, absPath);
        });
    }

    /** Notes that buffer `sourceId` closed: a new untitled buffer may take its id. */
    noteUntitledClosed(sourceId: string): void {
        if (this.files.get(sourceId) === sourceId) {
            this.files.delete(sourceId);
        }
        this.enqueue(() => {
            this.commitPending();
            this.deps.untitled?.delete(sourceId);
        });
    }

    /**
     * Notes that the file or folder at `fromAbs` moved to `toAbs`: runs of
     * buffers under it, even those already waiting, land in the moved files'
     * histories.
     */
    notePathMoved(fromAbs: string, toAbs: string): void {
        for (const [sourceId, file] of this.files) {
            const moved =
                file === sourceId ? null : movedFile(file, fromAbs, toAbs);
            if (moved !== null) {
                this.files.set(sourceId, moved);
            }
        }
        if (this.starting) {
            this.starting.file =
                movedFile(this.starting.file, fromAbs, toAbs) ??
                this.starting.file;
        }
        this.enqueue(async () => {
            await this.store?.moved(fromAbs, toAbs);
        });
    }

    /**
     * Makes restored `node` what the next run of `history` follows. The run
     * is one submitted from now on; until it lands, changes in what plays
     * follow what plays.
     */
    restore(history: PatchHistory, node: HeadNode): void {
        const restores = this.restores.get(history) ?? [];
        this.restores.set(history, restores);
        restores.push({ after: this.lastSubmitted, node: headOf(node) });
    }

    /**
     * Takes back the last restore of node `id`, and any after it. A run
     * submitted since still follows it.
     */
    undoRestore(history: PatchHistory, id: string): void {
        const restores = this.restores.get(history) ?? [];
        const at = restores.findLastIndex(
            ({ node, until }) => until === undefined && node.id === id,
        );
        if (at === -1) {
            return;
        }
        for (const restore of restores.slice(at)) {
            restore.until ??= this.lastSubmitted;
        }
    }

    /** The restored update the next run of `history` follows, or undefined when it follows the last played. */
    private restoredIn(history: PatchHistory): HeadNode | undefined {
        return this.restores
            .get(history)
            ?.findLast(({ until }) => until === undefined)?.node;
    }

    /** Makes the update that stood restored when run `updateId` was submitted, if any, the head of `history`. */
    private followRestored(history: PatchHistory, updateId: number): void {
        const restores = this.restores.get(history) ?? [];
        const followed = restores.findLast(
            ({ after, until = Infinity }) =>
                after < updateId && updateId <= until,
        );
        if (followed) {
            history.updateHead = followed.node;
        }
        this.restores.set(
            history,
            restores.filter(({ after }) => after >= updateId),
        );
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
            head: this.restoredIn(history) ?? history.updateHead,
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
        this.deps.playedRuns.check();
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
        if (control?.key === null) {
            return;
        }
        const store = this.store;
        const history = file ? await store?.open(file) : null;
        if (store !== this.store) {
            return;
        }
        const run = played ? this.runs.get(played.updateId) : undefined;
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
        const source = playedText(played, run?.bufferText);
        const pending = this.pending;
        if (
            pending?.history === history &&
            pending.edit.key === control?.key &&
            pending.edit.by === control?.by &&
            ts - pending.lastTs <= CONTROL_WINDOW_MS
        ) {
            this.coalesce(pending, source, heard);
            return;
        }
        this.commitPending();
        if (control === undefined) {
            this.followRestored(history, played.updateId);
        }
        const head = history.updateHead;
        if (head?.src === source) {
            this.sounding = { history, node: head };
            await this.starLanded(store, file!, played, head, ts);
            return;
        }
        const by = control ? control.by : run?.by;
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
            ...(by === undefined ? {} : { by }),
        };
        this.advance(history, node);
        if (control === undefined) {
            this.append(store, history, node, head);
            await this.starLanded(store, file!, played, node, ts);
            return;
        }
        this.pending = {
            edit: control,
            history,
            lastTs: ts,
            node,
            parent: head,
        };
        this.armCommit(this.pending);
    }

    /** Stars `node`, which the run `played` of `file` landed as at `ts`, when that run was to get a star. */
    private async starLanded(
        store: RecorderStore,
        file: string,
        played: PlayedSubmission,
        node: HeadNode,
        ts: number,
    ): Promise<void> {
        if (!this.starred || this.starred.updateId > played.updateId) {
            return;
        }
        const { by, updateId } = this.starred;
        this.starred = null;
        const opened =
            updateId === played.updateId ? await store.read(file) : null;
        if (opened) {
            this.starUpdate(store, opened.history, opened.fold, node, ts, by);
        }
    }

    /** Stars update `node` of `history`, folded as `fold`, unless it is starred. */
    private starUpdate(
        store: RecorderStore,
        history: PatchHistory,
        fold: HistoryFold,
        { id: node }: HeadNode,
        ts: number,
        by: string | undefined,
    ): void {
        if (!fold.stars.has(node)) {
            store.append(
                history,
                tagRecord(
                    fold,
                    { kind: 'star', name: '', node, op: 'set' },
                    ts,
                    by,
                ),
            );
        }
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
            this.append(
                this.store,
                pending.history,
                pending.node,
                pending.parent,
            );
        }
    }

    /** Writes `node` with its facet summary. */
    private append(
        store: RecorderStore,
        history: PatchHistory,
        node: UpdateRecord,
        parent: HeadNode | null,
    ): void {
        store.append(history, this.withFacets(node, parent));
    }

    private withFacets(node: UpdateRecord, parent: HeadNode | null) {
        return withFacetSummary(
            node,
            parent?.src ?? null,
            this.deps.resolveParamName,
        );
    }
}
