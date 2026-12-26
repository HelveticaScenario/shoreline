import type { StarResult } from '../../shared/historyTypes';
import { isSamePath } from '../../shared/sessionPaths';
import type { PlayedPatch } from '../submittedRuns';
import { withFacetSummary } from './historyFacets';
import { tagRecord } from './historyFold';
import { newId, stampAfter, type UpdateRecord } from './historyRecords';
import type {
    ControlEdit,
    Heard,
    HistoryRecorderDeps,
    RecordedHistory,
    RecorderStore,
    StoredNode,
} from './historyRecorderTypes';
import { headOf, type HeadNode } from './historyHeads';
import { MovingControl } from './movingControl';
import type { PatchHistory } from './openHistory';
import type { OpenedBuffer, PatchHistories } from './patchHistories';
import { Restores } from './restores';
import { RunOrigins, type SubmittedRunOrigin } from './runOrigins';
import { TaskQueue } from './taskQueue';

/**
 * Records each patch's history as the engine plays it: an update whenever
 * what plays changes from the history's head. Work runs in order after the
 * event that caused it, off the run's path; nothing a run or control edit
 * does waits on it.
 */
export class HistoryRecorder {
    private store: RecorderStore | null = null;
    private readonly origins = new RunOrigins();
    private readonly restores = new Restores();
    /** The run held for its bar that gets a star once it plays. */
    private starred: { updateId: number; by: string | undefined } | null = null;
    /** The update the engine plays now, or null when it plays none. */
    private sounding: StoredNode | null = null;
    private readonly moving: MovingControl;
    /** The control edit being applied. */
    private control: ControlEdit | undefined;
    private readonly tasks = new TaskQueue();

    constructor(private readonly deps: HistoryRecorderDeps) {
        this.moving = new MovingControl(
            (task) => this.enqueue(task),
            deps.resolveParamName,
        );
        deps.playedRuns.watchPlayed((played, revised) => {
            const heard: Heard = {
                ts: Date.now(),
                ...deps.transport(),
                ...(revised ? { control: this.control } : {}),
            };
            const { store } = this;
            const file = this.origins.fileOf(played?.updateId);
            this.enqueue(() => this.notePlayed(store, played, file, heard));
        });
    }

    /** Records into `store`'s histories from now on, or nowhere. */
    setStore(store: RecorderStore | null): void {
        const last = this.store;
        this.store = store;
        this.enqueue(async () => {
            this.moving.settle();
            await last?.flush();
            await store?.finishSaves();
        });
    }

    /** Notes where run `updateId`, which the engine just took, came from. */
    noteSubmitted(updateId: number, origin: SubmittedRunOrigin): void {
        const { senderId } = origin;
        this.origins.submitted(
            updateId,
            origin,
            senderId === undefined ? undefined : this.deps.peerName?.(senderId),
        );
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
        this.origins.start(file, run, sourceId);
    }

    /** Settles once the engine takes a run, or after `ms` without one. */
    nextSubmission(ms: number): Promise<void> {
        return this.origins.nextSubmission(ms);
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
        for (
            let run = this.origins.startingOf(file);
            run;
            run = this.origins.startingOf(file)
        ) {
            await run;
        }
        // Hears of a run that landed since what plays was last read.
        this.deps.playedRuns.check();
        const waiting = this.deps.playedRuns.waiting();
        const waitingFile = this.origins.fileOf(waiting?.updateId);
        if (waiting && waitingFile && isSamePath(waitingFile, file)) {
            const { updateId } = waiting;
            this.starred = { by, updateId };
            return { star: 'waiting', unplayed: waiting.source !== bufferText };
        }
        const ts = Date.now();
        const starred = await this.withStore(async (store) => {
            const recorded = await this.recorded(store, file);
            if (!recorded?.head) {
                return null;
            }
            const { head, history } = recorded;
            this.starUpdate(store, history, head, ts, by);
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
        this.origins.untitledSaved(sourceId, absPath);
        const adopt = this.store?.savedAs(sourceId, absPath);
        this.enqueue(async () => {
            // A held control edit is written into the file with the rest.
            this.moving.settle();
            await adopt?.();
        });
    }

    /** Notes that buffer `sourceId` closed: a new untitled buffer may take its id. */
    noteUntitledClosed(sourceId: string): void {
        this.origins.untitledClosed(sourceId);
        const { store } = this;
        this.enqueue(async () => {
            this.moving.settle();
            await store?.untitledClosed(sourceId);
        });
    }

    /**
     * Notes that the window opened with only `buffers`, or with files as
     * saved. In `store`, the histories of other untitled buffers go, and
     * their runs still to land are no patch's.
     */
    noteReopened(
        store: Pick<PatchHistories, 'reopened'>,
        buffers: readonly OpenedBuffer[],
    ): void {
        this.origins.untitledReopened(buffers.map(({ patch }) => patch));
        this.enqueue(store.reopened(buffers));
    }

    /**
     * Notes that the file or folder at `fromAbs` moved to `toAbs`: runs of
     * buffers under it, even those already waiting, land in the moved files'
     * histories.
     */
    notePathMoved(fromAbs: string, toAbs: string): void {
        this.origins.moved(fromAbs, toAbs);
        const follow = this.store?.moved(fromAbs, toAbs);
        if (follow) {
            this.enqueue(follow);
        }
    }

    /**
     * Makes restored `node` what the next run of `history` follows. The run
     * is one submitted from now on; until it lands, changes in what plays
     * follow what plays.
     */
    restore(history: PatchHistory, node: HeadNode): void {
        this.restores.add(history, node, this.origins.lastSubmitted);
    }

    /**
     * Takes back the last restore of node `id`, and any after it. A run
     * submitted since still follows it.
     */
    undoRestore(history: PatchHistory, id: string): void {
        this.restores.undo(history, id, this.origins.lastSubmitted);
    }

    /** Notes what the engine plays now, which no record says, and tells who views it. */
    private setSounding(next: StoredNode | null): void {
        const last = this.sounding;
        this.sounding = next;
        if (last?.node.id === next?.node.id) {
            return;
        }
        if (last?.history !== next?.history) {
            last?.store.changed(last.history);
        }
        next?.store.changed(next.history);
    }

    /** The history of the patch file at `filePath` as recorded so far, in order with recording. */
    read(filePath: string): Promise<RecordedHistory | null> {
        return this.withStore((store) => this.recorded(store, filePath));
    }

    /** The history of the patch file at `filePath` in `store` as recorded so far, for a `withStore` task. */
    async recorded(
        store: RecorderStore,
        filePath: string,
    ): Promise<RecordedHistory | null> {
        const opened = await store.read(filePath, (history) =>
            this.moving.heldIn(history),
        );
        if (!opened) {
            return null;
        }
        const { history } = opened;
        return {
            ...opened,
            head: this.restores.standing(history) ?? history.updateHead,
            sounding:
                this.sounding?.history === history ? this.sounding.node : null,
        };
    }

    /**
     * Runs `task` on the histories recorded into, in order with recording;
     * null while there are none. A `settle` task first writes the update of a
     * control being moved, so it finds the history as it stays.
     */
    withStore<T>(
        task: (store: RecorderStore) => Promise<T>,
        settle = false,
    ): Promise<T | null> {
        const { store } = this;
        return this.run(async () => {
            if (settle) {
                this.moving.settle();
            }
            return store && task(store);
        });
    }

    /** Writes everything recorded so far. */
    async flush(): Promise<void> {
        // Hears of a run that landed since what plays was last read.
        this.deps.playedRuns.check();
        const { store } = this;
        await this.run(() => this.moving.settle());
        await store?.flush();
    }

    /** Runs `task` after every earlier one; a failure is logged and rejects only its caller. */
    private run<T>(task: () => T | Promise<T>): Promise<T> {
        const result = this.tasks.run(task);
        result.catch((error: unknown) => {
            console.warn('History recording failed:', error);
        });
        return result;
    }

    private enqueue(task: () => void | Promise<void>): void {
        this.run(task).catch(() => {});
    }

    private async notePlayed(
        store: RecorderStore | null,
        played: PlayedPatch | null,
        file: string | null,
        heard: Heard,
    ): Promise<void> {
        const { control, ts } = heard;
        if (control?.key === null) {
            return;
        }
        const history = file ? await store?.open(file) : null;
        const sender = played
            ? this.origins.landedSender(played.updateId)
            : undefined;
        if (!played || !store || !history) {
            this.moving.settle();
            this.setSounding(null);
            return;
        }
        const { source } = played;
        if (this.moving.isMovedBy(control, history, ts)) {
            this.advance(store, history, this.moving.move(source, heard));
            return;
        }
        this.moving.settle();
        if (control === undefined) {
            const restored = this.restores.take(history, played.updateId);
            history.updateHead = restored ?? history.updateHead;
        }
        const head = history.updateHead;
        if (head?.src === source) {
            this.setSounding({ history, node: head, store });
            this.starLanded(store, history, played, head, ts);
            return;
        }
        const by = control ? control.by : sender;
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
        this.advance(store, history, node);
        if (control === undefined) {
            store.append(
                history,
                withFacetSummary(
                    node,
                    head?.src ?? null,
                    this.deps.resolveParamName,
                ),
            );
            this.starLanded(store, history, played, node, ts);
            return;
        }
        this.moving.start({
            edit: control,
            history,
            lastTs: ts,
            node,
            parent: head,
            store,
        });
    }

    /** Stars `node`, which the run `played` landed as in `history` at `ts`, when that run was to get a star. */
    private starLanded(
        store: RecorderStore,
        history: PatchHistory,
        played: PlayedPatch,
        node: HeadNode,
        ts: number,
    ): void {
        if (!this.starred || this.starred.updateId > played.updateId) {
            return;
        }
        const { by, updateId } = this.starred;
        this.starred = null;
        if (updateId === played.updateId) {
            this.starUpdate(store, history, node, ts, by);
        }
    }

    /** Stars update `node` of `history` unless it is starred. */
    private starUpdate(
        store: RecorderStore,
        history: PatchHistory,
        { id: node }: HeadNode,
        ts: number,
        by: string | undefined,
    ): void {
        if (!history.fold.stars.has(node)) {
            store.append(
                history,
                tagRecord(
                    history.fold,
                    { kind: 'star', name: '', node, op: 'set' },
                    ts,
                    by,
                ),
            );
        }
    }

    /** Makes `node` the head of `history` and what sounds. */
    private advance(
        store: RecorderStore,
        history: PatchHistory,
        node: HeadNode,
    ): void {
        history.updateHead = headOf(node);
        this.setSounding({ history, node: history.updateHead, store });
    }
}
