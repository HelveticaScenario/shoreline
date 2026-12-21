import fs from 'node:fs';
import path from 'node:path';
import { isPatchPath } from '../../shared/patchFiles';
import {
    readHistoryFile,
    readPatchText,
    sameStamp,
    statOf,
    type FileStamp,
} from './historyFiles';
import { foldHistory, type HistoryFold } from './historyFold';
import { headsAfter, headsOf, type Heads } from './historyHeads';
import {
    newId,
    rootIdOf,
    type HistoryRecord,
    type PathRecord,
} from './historyRecords';
import { findRenamed, HistoryContents, movedPath } from './historyRenames';
import {
    historyFilePath,
    HistoryWriter,
    type AppendResult,
    type PendingRecord,
} from './historyWriter';

/** The live state of one patch's history: where new updates and saves attach. */
export interface PatchHistory extends Heads {
    readonly rootId: string;
}

interface Loaded {
    history: PatchHistory;
    /** Every record read or written, by id. */
    records: Map<string, HistoryRecord>;
    /** `records` folded, until they next change. */
    fold: HistoryFold | null;
    /** The file's size and mtime as last read or appended by this store; null before it exists. */
    known: FileStamp | null;
    /** Another writer changed the file since `known`, so the file is read again before use. */
    stale: boolean;
    /** Records the file lost since they were in it, written back ahead of the next one. */
    missing: HistoryRecord[];
}

export interface HistoryStoreOptions {
    /** The text of the patch file at `absPath`, or null when unreadable. */
    readText?: (absPath: string) => Promise<string | null>;
    /** Called with a patch file's path once its history changes. */
    onChanged?: (absPath: string) => void;
}

function hold(loaded: Loaded, record: HistoryRecord): void {
    loaded.records.set(record.id, record);
    loaded.fold = null;
}

function foldOf(loaded: Loaded): HistoryFold {
    loaded.fold ??= foldHistory(loaded.records.values());
    return loaded.fold;
}

/**
 * The patch histories of one workspace folder, in its
 * `.shoreline/history/<root-id>.jsonl` files. It scans the folder in the
 * background for the path each history names, opens a patch's history for
 * recording, creating its root from the file's text when it has none, follows
 * the files' renames, and reads a history file again once another writer
 * changed it. Reading a patch without a history creates none.
 */
export class HistoryStore {
    readonly writer: HistoryWriter;
    private readonly shorelineDir: string;
    private readonly contents: HistoryContents;
    /**
     * Paths whose file a move replaced: the history naming one is of the
     * file that is gone, not of the one there.
     */
    private readonly replaced = new Set<string>();
    /** The text of each file read while it had no history: one started later begins with it. */
    private readonly seen = new Map<string, string>();
    private readonly loaded = new Map<string, Promise<Loaded | null>>();
    private readonly byRoot = new Map<string, Loaded>();
    private readonly scanned: Promise<void>;
    /** Matches files against renamed histories one at a time, so two never adopt one. */
    private adopting: Promise<unknown> = Promise.resolve();
    private readonly readText: (absPath: string) => Promise<string | null>;

    constructor(
        private readonly workspaceRoot: string,
        private readonly options: HistoryStoreOptions = {},
    ) {
        this.readText = options.readText ?? readPatchText;
        this.shorelineDir = path.join(workspaceRoot, '.shoreline');
        this.writer = new HistoryWriter(this.shorelineDir, (result) =>
            this.absorb(result),
        );
        this.contents = new HistoryContents(this.shorelineDir);
        this.scanned = this.contents.scan();
    }

    /**
     * The history of the patch file at `absPath`, created when it has none; null
     * for a file outside the workspace or not a patch.
     */
    async open(absPath: string): Promise<PatchHistory | null> {
        return (await this.openLoaded(absPath, true))?.history ?? null;
    }

    /**
     * The history of the patch file at `absPath` and its records folded,
     * those not yet written and `extra`'s for it included; null while it has
     * none.
     */
    async read(
        absPath: string,
        extra: (history: PatchHistory) => readonly HistoryRecord[] = () => [],
    ): Promise<{ history: PatchHistory; fold: HistoryFold } | null> {
        const loaded = await this.openLoaded(absPath, false);
        if (!loaded) {
            return null;
        }
        const { history } = loaded;
        const added = [
            ...this.writer.pending(history.rootId),
            ...extra(history),
        ];
        return {
            fold:
                added.length === 0
                    ? foldOf(loaded)
                    : foldHistory([...loaded.records.values(), ...added]),
            history,
        };
    }

    /** Queues `record` for `history`'s file. */
    append(history: PatchHistory, record: PendingRecord): void {
        const loaded = this.byRoot.get(history.rootId);
        for (const lost of loaded?.missing.splice(0) ?? []) {
            this.writer.append(history.rootId, lost);
        }
        this.writer.append(history.rootId, record);
    }

    /** Tells listeners that what a view of `history` shows changed. */
    changed(history: PatchHistory): void {
        this.notify(history.rootId);
    }

    /** Writes every queued record. */
    flush(): Promise<void> {
        return this.writer.flush();
    }

    /**
     * Notes that the file or folder at `fromAbs` moved to `toAbs`: every
     * history under it names its new path.
     */
    async moved(fromAbs: string, toAbs: string): Promise<void> {
        await this.scanned;
        await Promise.all(this.loaded.values());
        const from = this.relOf(fromAbs);
        const to = this.relOf(toAbs);
        if (from === null || to === null) {
            return;
        }
        this.seen.clear();
        for (const rel of [
            ...this.contents.byPath().keys(),
            ...this.loaded.keys(),
        ]) {
            if (
                movedPath(rel, to, to) !== null &&
                movedPath(rel, from, to) === null
            ) {
                this.loaded.delete(rel);
                this.replaced.add(rel);
            }
        }
        for (const [rel, { rootId }] of this.contents.byPath()) {
            const next = movedPath(rel, from, to);
            if (next === null) {
                continue;
            }
            this.replaced.delete(next);
            const record = this.contents.pathRecord(rootId, next);
            const loaded = this.byRoot.get(rootId);
            if (loaded) {
                this.write(loaded, record);
            } else {
                this.writer.append(rootId, record);
            }
        }
        for (const [rel, loading] of [...this.loaded]) {
            const next = movedPath(rel, from, to);
            if (next !== null) {
                this.loaded.delete(rel);
                this.loaded.set(next, loading);
            }
        }
    }

    /** The history of the file at `absPath`; one is started for it only to `create`. */
    private async openLoaded(
        absPath: string,
        create: boolean,
    ): Promise<Loaded | null> {
        await this.scanned;
        const rel = this.relOf(absPath);
        if (rel === null || !isPatchPath(rel)) {
            return null;
        }
        const underway = this.loaded.get(rel);
        const loading = underway ?? this.load(rel, absPath, create);
        this.loaded.set(rel, loading);
        let loaded: Loaded | null = null;
        try {
            loaded = await loading;
        } finally {
            // A file without a history is looked up again next time.
            if (!loaded && this.loaded.get(rel) === loading) {
                this.loaded.delete(rel);
            }
        }
        if (!loaded && underway && create) {
            // What was underway may have been a read, which starts none.
            return this.openLoaded(absPath, create);
        }
        if (loaded) {
            const arrived = await this.refresh(loaded);
            if (arrived.length > 0) {
                const diskText = await this.readText(absPath);
                const { history } = loaded;
                Object.assign(
                    history,
                    headsAfter(history, foldOf(loaded), arrived, diskText),
                );
            }
        }
        return loaded;
    }

    /** `absPath` relative to the workspace, `/`-separated, when it is inside it and not in `.shoreline`. */
    private relOf(absPath: string): string | null {
        const rel = path.relative(this.workspaceRoot, absPath);
        const parts = rel.split(path.sep);
        if (
            !path.isAbsolute(absPath) ||
            rel === '' ||
            path.isAbsolute(rel) ||
            parts[0] === '..' ||
            parts[0] === '.shoreline'
        ) {
            return null;
        }
        return parts.join('/');
    }

    private async load(
        rel: string,
        absPath: string,
        create: boolean,
    ): Promise<Loaded | null> {
        const diskText = await this.readText(absPath);
        let rootText = diskText;
        let rootId = this.rootAt(rel);
        if (rootId === undefined) {
            // Another writer may have brought the file's history.
            await this.contents.scan();
            rootId = this.rootAt(rel);
        }
        let adopted: { rootId: string; record: PathRecord } | null = null;
        if (rootId === undefined) {
            if (diskText === null) {
                return null;
            }
            adopted = await this.adoptRenamed(rel, diskText);
            rootText = this.seen.get(rel) ?? diskText;
            if (!adopted && !create) {
                this.seen.set(rel, rootText);
                return null;
            }
            rootId = adopted?.rootId ?? this.newRootId(rel, rootText);
            this.seen.delete(rel);
        }
        this.replaced.delete(rel);
        const held = this.byRoot.get(rootId);
        const loaded: Loaded = held ?? {
            history: { rootId, saveHead: null, updateHead: null },
            fold: null,
            known: null,
            missing: [],
            records: new Map(),
            stale: true,
        };
        this.byRoot.set(rootId, loaded);
        await this.refresh(loaded);
        if (!loaded.records.has(rootId) && rootText !== null) {
            this.write(loaded, {
                facets: [],
                id: rootId,
                prev: null,
                src: rootText,
                t: 'u',
                ts: Date.now(),
            });
        }
        if (adopted) {
            this.write(loaded, adopted.record);
        }
        const namesPath = [...loaded.records.values()].some(
            ({ t }) => t === 'path',
        );
        if (!namesPath || this.contents.pathOf(rootId) !== rel) {
            this.write(loaded, this.contents.pathRecord(rootId, rel));
        }
        if (!held) {
            Object.assign(loaded.history, headsOf(foldOf(loaded), diskText));
        }
        return loaded;
    }

    /** The id of the history of the file at `rel`, if known. */
    private rootAt(rel: string): string | undefined {
        return this.replaced.has(rel)
            ? undefined
            : this.contents.byPath().get(rel)?.rootId;
    }

    /**
     * The id of a new history for the file at `rel` holding `text`: one other
     * machines derive too, unless a file since renamed away from `rel` has it.
     */
    private newRootId(rel: string, text: string): string {
        const derived = rootIdOf(rel, text);
        return this.contents.pathOf(derived) === null ? derived : newId();
    }

    /**
     * The history of a file renamed outside the app to `rel`, which now
     * names `rel`; null when `text` is new or a copy of a file still there.
     */
    private adoptRenamed(
        rel: string,
        text: string,
    ): Promise<{ rootId: string; record: PathRecord } | null> {
        const adopted = this.adopting.then(async () => {
            const rootId = await findRenamed(this.contents, text, (at) =>
                fs.promises
                    .access(path.join(this.workspaceRoot, ...at.split('/')))
                    .then(
                        () => true,
                        () => false,
                    ),
            );
            if (rootId === null) {
                return null;
            }
            const from = this.contents.pathOf(rootId);
            if (
                from !== null &&
                this.contents.byPath().get(from)?.rootId === rootId
            ) {
                this.loaded.delete(from);
            }
            return { record: this.contents.pathRecord(rootId, rel), rootId };
        });
        this.adopting = adopted.catch(() => {});
        return adopted;
    }

    /** Queues `record` and holds it in memory at once, as it is already part of the history. */
    private write(loaded: Loaded, record: HistoryRecord): void {
        hold(loaded, record);
        this.contents.note(loaded.history.rootId, record);
        this.append(loaded.history, record);
    }

    /**
     * Reads the file again when another writer changed it, for the records
     * that writer added. Records it took out, as switching Git branches does,
     * stay in the history and are noted as missing from the file.
     */
    private async refresh(loaded: Loaded): Promise<HistoryRecord[]> {
        const { rootId } = loaded.history;
        const file = historyFilePath(this.shorelineDir, rootId);
        const now = await statOf(file);
        if (!loaded.stale && sameStamp(now, loaded.known)) {
            return [];
        }
        const pendingIds = () =>
            this.writer.pending(rootId).map(({ id }) => id);
        const queued = pendingIds();
        const { known, records } = await readHistoryFile(file);
        if (now && !known) {
            // Unreadable for now, which says nothing about what it holds.
            return [];
        }
        // This store's own appends stay pending until it hears of them.
        const own = new Set([...queued, ...pendingIds()]);
        const arrived = records.filter(
            ({ id }) => !loaded.records.has(id) && !own.has(id),
        );
        for (const record of records) {
            hold(loaded, record);
            this.contents.note(rootId, record);
        }
        const onDisk = new Set(records.map(({ id }) => id));
        loaded.missing = [...loaded.records.values()].filter(
            ({ id }) => !onDisk.has(id) && !own.has(id),
        );
        loaded.known = known;
        loaded.stale = false;
        return arrived;
    }

    private notify(rootId: string): void {
        const rel = this.contents.pathOf(rootId);
        if (rel !== null) {
            this.options.onChanged?.(
                path.join(this.workspaceRoot, ...rel.split('/')),
            );
        }
    }

    /**
     * Notes this store's own append: the file is current when nothing else
     * wrote to it before or during the append.
     */
    private absorb({
        after,
        records,
        rootId,
        sizeBefore,
        written,
    }: AppendResult) {
        for (const record of records) {
            this.contents.note(rootId, record);
        }
        this.notify(rootId);
        const loaded = this.byRoot.get(rootId);
        if (!loaded) {
            return;
        }
        for (const record of records) {
            hold(loaded, record);
        }
        if (
            sizeBefore === (loaded.known?.size ?? 0) &&
            after.size === sizeBefore + written
        ) {
            loaded.known = { mtimeMs: after.mtimeMs, size: after.size };
        } else {
            loaded.stale = true;
        }
    }
}
