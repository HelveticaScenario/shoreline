import type { FacetParamResolver } from '@shoreline/lang';
import { withFacetSummary } from './historyFacets';
import type { HeadNode } from './historyHeads';
import { stampAfter, type UpdateRecord } from './historyRecords';
import type { ControlEdit, Heard, RecorderStore } from './historyRecorderTypes';
import type { PatchHistory } from './openHistory';

/** Consecutive edits of one control this close together make one update. */
export const CONTROL_WINDOW_MS = 10_000;

/** The update a control being moved makes, which its next edit replaces. */
interface ControlUpdate {
    store: RecorderStore;
    history: PatchHistory;
    node: UpdateRecord;
    parent: HeadNode | null;
    edit: ControlEdit;
    lastTs: number;
}

/** The control being moved, whose edits become one update of a history once it rests. */
export class MovingControl {
    private update: ControlUpdate | null = null;
    private timer: ReturnType<typeof setTimeout> | undefined;

    constructor(
        /** Runs a task in order with recording. */
        private readonly enqueue: (task: () => void) => void,
        private readonly resolveParamName?: () =>
            FacetParamResolver | undefined,
    ) {}

    /** Whether an edit of `history`'s patch at `ts` goes on moving the control. */
    isMovedBy(
        edit: ControlEdit | undefined,
        history: PatchHistory,
        ts: number,
    ): boolean {
        const update = this.update;
        return (
            update?.history === history &&
            update.edit.key === edit?.key &&
            update.edit.by === edit?.by &&
            ts - update.lastTs <= CONTROL_WINDOW_MS
        );
    }

    /** Holds `update`, which the first edit of a control made. */
    start(update: ControlUpdate): void {
        this.update = update;
        this.waitForRest();
    }

    /**
     * Makes `source` what the control's update plays, and returns the head
     * it leaves: the update, or its parent once the control is back there.
     */
    move(source: string, { bar, bpm, ts }: Heard): HeadNode {
        const update = this.update!;
        const { parent } = update;
        if (source === parent?.src) {
            this.drop();
            return parent;
        }
        update.node = {
            ...update.node,
            bar,
            bpm,
            src: source,
            ts: stampAfter(ts, parent),
        };
        update.lastTs = ts;
        this.waitForRest();
        return update.node;
    }

    /** Writes the control's update, so that no later edit changes it. */
    settle(): void {
        const update = this.drop();
        update?.store.append(update.history, this.summarized(update));
    }

    /** The update of `history` still held, if any. */
    heldIn(history: PatchHistory): UpdateRecord[] {
        return this.update?.history === history
            ? [this.summarized(this.update)]
            : [];
    }

    private drop(): ControlUpdate | null {
        const { update } = this;
        clearTimeout(this.timer);
        this.update = null;
        return update;
    }

    private waitForRest(): void {
        clearTimeout(this.timer);
        const timer = setTimeout(
            () =>
                this.enqueue(() => {
                    if (this.timer === timer) {
                        this.settle();
                    }
                }),
            CONTROL_WINDOW_MS,
        );
        this.timer = timer;
    }

    private summarized({ node, parent }: ControlUpdate): UpdateRecord {
        return withFacetSummary(
            node,
            parent?.src ?? null,
            this.resolveParamName,
        );
    }
}
