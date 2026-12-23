import { expect } from 'vitest';
import { foldHistory } from '../historyFold';
import type { HistoryRecord } from '../historyRecords';
import type { PatchHistory } from '../historyStore';
import type { PendingRecord } from '../historyWriter';

/** What a test saw happen, in order. */
export type ModelEvent =
    | {
          kind: 'played';
          played: { file: string; source: string; updateId: number } | null;
          /** The control edited; null for a code-only edit; undefined for none. */
          control: string | null | undefined;
          ts: number;
      }
    /** `waiting` is the run of `file` still to land, which gets the star. */
    | { kind: 'star'; file: string; waiting: number | null }
    /** The untitled buffer `from` was saved as the file `to`. */
    | { kind: 'saved'; from: string; to: string };

/** An update as compared: its parent is its index among the updates. */
export interface UpdateShape {
    file: string;
    src: string;
    parent: number | null;
    control: boolean;
    starred: boolean;
    bpm?: number;
    bar?: number;
}

/** A store holding histories in memory, one for every patch that plays. */
export class MemoryStore {
    private readonly histories = new Map<string, PatchHistory>();
    private queued: { history: PatchHistory; record: PendingRecord }[] = [];
    private readonly log: { history: PatchHistory; record: HistoryRecord }[] =
        [];

    async open(file: string): Promise<PatchHistory> {
        let history = this.histories.get(file);
        if (!history) {
            history = { historyId: file, updateHead: null };
            this.histories.set(file, history);
        }
        return history;
    }

    /** The scenarios move no file. */
    async moved(): Promise<void> {}

    async savedAs(id: string, file: string): Promise<void> {
        const history = this.histories.get(id);
        this.histories.delete(id);
        if (history) {
            history.historyId = file;
            this.histories.set(file, history);
        }
    }

    async read(file: string) {
        const history = this.histories.get(file);
        if (!history) {
            return null;
        }
        await this.flush();
        return { fold: foldHistory(this.recordsOf(history)), history };
    }

    append(history: PatchHistory, record: PendingRecord): void {
        this.queued.push({ history, record });
    }

    changed(): void {}

    async flush(): Promise<void> {
        for (const { history, record } of this.queued) {
            this.log.push({
                history,
                record: typeof record === 'function' ? record() : record,
            });
        }
        this.queued = [];
    }

    /** Every record written, in order. */
    records(): HistoryRecord[] {
        return this.log.map(({ record }) => record);
    }

    private recordsOf(history: PatchHistory): HistoryRecord[] {
        return this.log
            .filter((entry) => entry.history === history)
            .map(({ record }) => record);
    }

    /** The updates written, in order. */
    updates(): UpdateShape[] {
        const { stars } = foldHistory(this.records());
        const updates = this.log.flatMap(({ history, record }) =>
            record.t === 'u' ? [{ file: history.historyId, u: record }] : [],
        );
        return updates.map(({ file, u }) => {
            expect(u.facets).toBeInstanceOf(Array);
            const parent = updates.findIndex((other) => other.u.id === u.prev);
            expect(parent === -1).toBe(u.prev === null);
            return {
                bar: u.bar,
                bpm: u.bpm,
                control: u.control === true,
                file,
                parent: parent === -1 ? null : parent,
                src: u.src,
                starred: stars.has(u.id),
            };
        });
    }
}

interface ModelNode {
    file: string;
    src: string;
    parent: ModelNode | null;
    control: boolean;
    starred?: true;
    removed?: true;
}

/** Edits of one control that make `node`. */
interface Group {
    node: ModelNode;
    key: string;
    lastTs: number;
}

/**
 * The updates a history records for `events`: one whenever what plays from a
 * patch differs from its head, edits of one control within `windowMs` of each
 * other merged into one, which disappears when they return to its parent's
 * text. A star goes to the run of the patch still to land once it does, or
 * else to the patch's head.
 */
export function recorderModel(
    events: readonly ModelEvent[],
    windowMs: number,
): UpdateShape[] {
    const nodes: ModelNode[] = [];
    const heads = new Map<string, ModelNode | null>();
    let group = null as Group | null;
    let starred: number | null = null;

    for (const event of events) {
        if (event.kind === 'saved') {
            group = null;
            heads.set(event.to, heads.get(event.from) ?? null);
            heads.delete(event.from);
            for (const node of nodes) {
                if (node.file === event.from) {
                    node.file = event.to;
                }
            }
            continue;
        }
        if (event.kind === 'star') {
            if (event.waiting !== null) {
                starred = event.waiting;
                continue;
            }
            group = null;
            const head = heads.get(event.file);
            if (head) {
                head.starred = true;
            }
            continue;
        }
        const { control, played, ts } = event;
        if (control === null) {
            continue;
        }
        if (!played) {
            group = null;
            continue;
        }
        const { file, source, updateId } = played;
        if (
            group?.node.file === file &&
            group.key === control &&
            ts - group.lastTs <= windowMs
        ) {
            if (source === group.node.parent?.src) {
                group.node.removed = true;
                heads.set(file, group.node.parent);
                group = null;
            } else {
                group.node.src = source;
                group.lastTs = ts;
            }
            continue;
        }
        group = null;
        let head = heads.get(file) ?? null;
        const isNew = head?.src !== source;
        if (isNew) {
            const node: ModelNode = {
                control: control !== undefined,
                file,
                parent: head,
                src: source,
            };
            nodes.push(node);
            heads.set(file, node);
            head = node;
        }
        if (isNew && control !== undefined) {
            group = { key: control, lastTs: ts, node: head! };
        } else if (starred !== null && starred <= updateId) {
            if (starred === updateId) {
                head!.starred = true;
            }
            starred = null;
        }
    }
    const live = nodes.filter((node) => !node.removed);
    return live.map((node) => ({
        bar: 3,
        bpm: 120,
        control: node.control,
        file: node.file,
        parent: node.parent && live.indexOf(node.parent),
        src: node.src,
        starred: node.starred === true,
    }));
}
