import { expect } from 'vitest';
import { foldHistory } from '../historyFold';
import type { HistoryRecord } from '../historyRecords';
import type { PatchHistory } from '../openHistory';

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
    /** Run `updateId` of `file` was submitted. */
    | { kind: 'submitted'; file: string; updateId: number }
    /** The `index`th update of `file` was restored, as the restore `restore`. */
    | { kind: 'restored'; file: string; index: number; restore: number }
    /** Restore `restore` of `file` was undone. */
    | { kind: 'undone'; file: string; restore: number }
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
    private queued: { history: PatchHistory; record: HistoryRecord }[] = [];
    private readonly log: { history: PatchHistory; record: HistoryRecord }[] =
        [];

    async open(file: string): Promise<PatchHistory> {
        const open = this.histories.get(file);
        if (open) {
            return open;
        }
        const foldOf = (history: PatchHistory) => {
            void this.flush();
            return foldHistory(this.recordsOf(history));
        };
        const history: PatchHistory = {
            get fold() {
                return foldOf(this);
            },
            historyId: file,
            updateHead: null,
        };
        this.histories.set(file, history);
        return history;
    }

    async finishSaves(): Promise<void> {}

    /** The scenarios move no file. */
    moved() {
        return async () => {};
    }

    savedAs(id: string, file: string) {
        return async () => {
            const history = this.histories.get(id);
            this.histories.delete(id);
            if (history) {
                history.historyId = file;
                this.histories.set(file, history);
            }
        };
    }

    async untitledClosed(id: string): Promise<void> {
        this.histories.delete(id);
    }

    async read(file: string) {
        const history = this.histories.get(file);
        if (!history) {
            return null;
        }
        return { fold: history.fold, history };
    }

    append(history: PatchHistory, record: HistoryRecord): void {
        this.queued.push({ history, record });
    }

    changed(): void {}

    async flush(): Promise<void> {
        this.log.push(...this.queued);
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

    /** The ids of the updates of `file`, in the order recorded. */
    updateIds(file: string): string[] {
        void this.flush();
        const history = this.histories.get(file);
        return history
            ? this.recordsOf(history).flatMap((r) => (r.t === 'u' ? r.id : []))
            : [];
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
 * else to the patch's head, which is the update restored last while its
 * restore stands. A run follows the restore standing when it was submitted,
 * and uses up every one made until then.
 */
export function recorderModel(
    events: readonly ModelEvent[],
    windowMs: number,
): UpdateShape[] {
    const nodes: ModelNode[] = [];
    const heads = new Map<string, ModelNode | null>();
    let group = null as Group | null;
    let starred: number | null = null;
    const standing = new Map<string, { node: ModelNode; restore: number }[]>();
    const standingIn = (file: string) => standing.get(file) ?? [];
    /** The newest restore made when each run was submitted, and the update it follows. */
    const submitted = new Map<number, { last: number; node?: ModelNode }>();
    let lastRestore = -1;

    for (const event of events) {
        if (event.kind === 'saved') {
            group = null;
            heads.set(event.to, heads.get(event.from) ?? null);
            heads.delete(event.from);
            standing.set(event.to, standingIn(event.from));
            standing.delete(event.from);
            for (const node of nodes) {
                if (node.file === event.from) {
                    node.file = event.to;
                }
            }
            continue;
        }
        if (event.kind === 'submitted') {
            submitted.set(event.updateId, {
                last: lastRestore,
                node: standingIn(event.file).at(-1)?.node,
            });
            continue;
        }
        if (event.kind === 'restored') {
            group = null;
            lastRestore = event.restore;
            const node = nodes.filter(
                (n) => !n.removed && n.file === event.file,
            )[event.index];
            standing.set(event.file, [
                ...standingIn(event.file),
                { node, restore: event.restore },
            ]);
            continue;
        }
        if (event.kind === 'undone') {
            standing.set(
                event.file,
                standingIn(event.file).filter(
                    ({ restore }) => restore !== event.restore,
                ),
            );
            continue;
        }
        if (event.kind === 'star') {
            if (event.waiting !== null) {
                starred = event.waiting;
                continue;
            }
            group = null;
            const head =
                standingIn(event.file).at(-1)?.node ?? heads.get(event.file);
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
        const run = control === undefined && submitted.get(updateId);
        if (run) {
            if (run.node) {
                heads.set(file, run.node);
            }
            standing.set(
                file,
                standingIn(file).filter(({ restore }) => restore > run.last),
            );
        }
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
