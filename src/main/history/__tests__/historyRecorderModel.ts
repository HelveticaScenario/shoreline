import { expect } from 'vitest';
import type { HistoryRecord } from '../historyRecords';
import type { PatchHistory } from '../historyStore';
import type { PendingRecord } from '../historyWriter';

/** What a test saw happen, in order. */
export type ModelEvent =
    | {
          kind: 'played';
          played: { file: string | undefined; source: string } | null;
          /** The control edited; null for a code-only edit; undefined for none. */
          control: string | null | undefined;
          ts: number;
          /** The run that landed, for a landing. */
          updateId?: number;
          /** The node the landed run auditions: `root` or its index among the written updates. */
          plays?: NodeRef;
      }
    | {
          /** A restore made `node` what the next run landing after run `after` follows. */
          kind: 'branch';
          file: string;
          node: NodeRef;
          after: number;
      }
    | {
          kind: 'save';
          file: string;
          text: string;
          ts: number;
          /** The save made the untitled buffer that plays `text` this file. */
          promoted: boolean;
      };

/** A history's root, or an update by its index among the updates written. */
export type NodeRef = 'root' | number;

/** An update as compared: its parent is `root` or its index among the updates. */
export interface UpdateShape {
    file: string;
    src: string;
    parent: 'root' | number;
    control: boolean;
    bpm?: number;
    bar?: number;
}

/** A save as compared: `prev` and `u` are indexes among the saves and updates. */
export interface SaveShape {
    file: string;
    src: string;
    prev: number | null;
    u: 'root' | number | null;
}

const ROOT = 'root:';

/** A store holding histories in memory, each rooted in its file's text in `disk`. */
export class MemoryStore {
    private readonly histories = new Map<string, PatchHistory>();
    private queued: { file: string; record: PendingRecord }[] = [];
    private readonly log: { file: string; record: HistoryRecord }[] = [];

    constructor(private readonly disk: ReadonlyMap<string, string>) {}

    async open(absPath: string): Promise<PatchHistory | null> {
        let history = this.histories.get(absPath);
        const text = this.disk.get(absPath);
        if (!history && text !== undefined) {
            const rootId = `${ROOT}${absPath}`;
            history = {
                rootId,
                saveHead: null,
                updateHead: { id: rootId, src: text },
            };
            this.histories.set(absPath, history);
        }
        return history ?? null;
    }

    /** The scenarios neither move files nor read views. */
    async moved(): Promise<void> {}

    async read(): Promise<null> {
        return null;
    }

    /** The files the recorder said changed, in order. */
    readonly changes: string[] = [];

    changed(rootId: string): void {
        this.changes.push(rootId.slice(ROOT.length));
    }

    append(history: PatchHistory, record: PendingRecord): void {
        this.queued.push({ file: history.rootId.slice(ROOT.length), record });
    }

    async flush(): Promise<void> {
        for (const { file, record } of this.queued) {
            this.log.push({
                file,
                record: typeof record === 'function' ? record() : record,
            });
        }
        this.queued = [];
    }

    /** The id and text of every update of `file` written or queued, in order. */
    updates(file: string): { id: string; src: string }[] {
        return [...this.log, ...this.queued]
            .filter((entry) => entry.file === file)
            .map(({ record }) =>
                typeof record === 'function' ? record() : record,
            )
            .filter((record) => record.t === 'u')
            .map(({ id, src }) => ({ id, src }));
    }

    /** Every record written, in order. */
    records(): HistoryRecord[] {
        return this.log.map(({ record }) => record);
    }

    written(kind: 'u'): UpdateShape[];
    written(kind: 's'): SaveShape[];
    written(kind: 'u' | 's'): UpdateShape[] | SaveShape[] {
        const updates = this.log.filter(({ record }) => record.t === 'u');
        const saves = this.log.filter(({ record }) => record.t === 's');
        const indexIn = (list: typeof updates, id: string) =>
            list.findIndex(({ record }) => record.id === id);
        const updateRef = (id: string) =>
            id.startsWith(ROOT) ? ('root' as const) : indexIn(updates, id);
        if (kind === 'u') {
            return updates.map(({ file, record }) => {
                const u = record as Extract<HistoryRecord, { t: 'u' }>;
                expect(u.facets).toBeInstanceOf(Array);
                return {
                    bar: u.bar,
                    bpm: u.bpm,
                    control: u.control === true,
                    file,
                    parent: updateRef(u.p[0]),
                    src: u.src,
                };
            });
        }
        return saves.map(({ file, record }) => {
            const s = record as Extract<HistoryRecord, { t: 's' }>;
            return {
                file,
                prev: s.prev === null ? null : indexIn(saves, s.prev),
                src: s.src,
                u: s.u === undefined ? null : updateRef(s.u),
            };
        });
    }
}

interface ModelNode {
    file: string;
    src: string;
    parent: ModelNode | 'root';
    control: boolean;
    removed?: true;
}

/**
 * The updates and saves a history records for `events`: an update whenever
 * what plays from a file differs from its head, edits of one control within
 * `windowMs` of each other merged into one, which disappears when they
 * return to its parent's text; a save links the update that sounds when it
 * plays the saved text, and a save of the text an untitled buffer plays
 * sounds the file's head when that plays the same text. An audition
 * sounds its node when it plays the node's text, else adds an update
 * following the node, and never moves the head; a restore's node becomes
 * the head once a later run lands.
 */
export function recorderModel(
    events: readonly ModelEvent[],
    disk: ReadonlyMap<string, string>,
    windowMs: number,
): { updates: UpdateShape[]; saves: SaveShape[] } {
    const nodes: ModelNode[] = [];
    const heads = new Map<string, ModelNode | 'root'>();
    const lastSave = new Map<string, number>();
    const saves: (Omit<SaveShape, 'u'> & { u: ModelNode | 'root' | null })[] =
        [];
    let group: {
        node: ModelNode;
        key: string;
        lastTs: number;
        parent: ModelNode | 'root';
    } | null = null;
    let sounding: {
        file: string;
        src: string;
        node: ModelNode | 'root';
    } | null = null;
    const branches = new Map<
        string,
        { node: ModelNode | 'root'; after: number }
    >();
    const srcOf = (node: ModelNode | 'root', file: string) =>
        node === 'root' ? disk.get(file)! : node.src;
    const nodeOf = (ref: NodeRef, file: string) =>
        ref === 'root'
            ? ('root' as const)
            : nodes.filter((node) => !node.removed && node.file === file)[ref];

    for (const event of events) {
        if (event.kind === 'branch') {
            group = null;
            branches.set(event.file, {
                after: event.after,
                node: nodeOf(event.node, event.file),
            });
            continue;
        }
        if (event.kind === 'save') {
            group = null;
            const { file, promoted, text } = event;
            const head = heads.get(file) ?? 'root';
            heads.set(file, head);
            if (promoted && srcOf(head, file) === text) {
                sounding = { file, node: head, src: text };
            }
            saves.push({
                file,
                prev: lastSave.get(file) ?? null,
                src: text,
                u:
                    sounding?.file === file && sounding.src === text
                        ? sounding.node
                        : null,
            });
            lastSave.set(file, saves.length - 1);
            continue;
        }
        const { control, played, ts } = event;
        if (control === null) {
            continue;
        }
        if (!played?.file) {
            group = null;
            sounding = null;
            continue;
        }
        const { file, source } = played;
        let head = heads.get(file) ?? 'root';
        heads.set(file, head);
        if (
            group?.node.file === file &&
            group.key === control &&
            ts - group.lastTs <= windowMs
        ) {
            if (source === srcOf(group.parent, file)) {
                group.node.removed = true;
                heads.set(file, group.parent);
                sounding = { file, node: group.parent, src: source };
                group = null;
            } else {
                group.node.src = source;
                group.lastTs = ts;
                sounding = { file, node: group.node, src: source };
            }
            continue;
        }
        group = null;
        if (event.plays !== undefined) {
            const plays = nodeOf(event.plays, file);
            if (srcOf(plays, file) === source) {
                sounding = { file, node: plays, src: source };
                continue;
            }
            const node: ModelNode = {
                control: false,
                file,
                parent: plays,
                src: source,
            };
            nodes.push(node);
            sounding = { file, node, src: source };
            continue;
        }
        const branch = branches.get(file);
        if (
            branch &&
            control === undefined &&
            (event.updateId ?? 0) > branch.after
        ) {
            branches.delete(file);
            head = branch.node;
            heads.set(file, head);
        }
        if (srcOf(head, file) === source) {
            sounding = { file, node: head, src: source };
            continue;
        }
        const node: ModelNode = {
            control: control !== undefined,
            file,
            parent: head,
            src: source,
        };
        nodes.push(node);
        heads.set(file, node);
        sounding = { file, node, src: source };
        if (control !== undefined) {
            group = { key: control, lastTs: ts, node, parent: head };
        }
    }
    const live = nodes.filter((node) => !node.removed);
    const ref = (node: ModelNode | 'root') =>
        node === 'root' ? ('root' as const) : live.indexOf(node);
    return {
        saves: saves.map((save) => ({
            ...save,
            u: save.u === null ? null : ref(save.u),
        })),
        updates: live.map((node) => ({
            bar: 3,
            bpm: 120,
            control: node.control,
            file: node.file,
            parent: ref(node.parent),
            src: node.src,
        })),
    };
}
