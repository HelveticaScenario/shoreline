import path from 'node:path';
import { toUntitledSessionPath } from '../../shared/sessionPaths';
import {
    readHistoryFile,
    readPatchFile,
    sameStamp,
    statOf,
    type FileStamp,
    type PatchFile,
} from './historyFiles';
import { foldHistory, type HistoryFold } from './historyFold';
import { headAfter, headIn, type HeadNode } from './historyHeads';
import { newId, type HistoryRecord } from './historyRecords';
import { HistoryContents, movedPath } from './historyRenames';
import { PatchIdentities } from './patchIdentities';
import {
    historyFilePath,
    HistoryWriter,
    type AppendResult,
    type PendingRecord,
} from './historyWriter';

/** The live state of one patch's history. */
export interface PatchHistory {
    /** Names the history's file. An untitled buffer's changes when it is saved. */
    historyId: string;
    /** The update the next one follows, or null before the first. */
    updateHead: HeadNode | null;
}

interface Loaded {
    history: PatchHistory;
    /** The id the patch file's header held when its history was found. */
    header: string | null;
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

/** The histories of untitled buffers, by buffer id, kept in memory until they are saved. */
export type UntitledHistories = Map<string, Loaded>;

export interface HistoryStoreOptions {
    /** Called with a patch file's path, or an untitled buffer's id, once its history changes. */
    onChanged?: (filePath: string) => void;
    /** Shared by the stores of the workspaces the app opens, as untitled buffers stay open. */
    untitled?: UntitledHistories;
}

/** Whether `filePath` is an untitled buffer's id, which stands for its path. */
const isUntitled = (filePath: string): boolean =>
    toUntitledSessionPath(filePath) !== null;

const emptyHistory = (historyId: string, header: string | null): Loaded => ({
    fold: null,
    header,
    history: { historyId, updateHead: null },
    known: null,
    missing: [],
    records: new Map(),
    stale: true,
});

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
 * `.shoreline/history/<id>.jsonl` files. A patch file's header holds the id
 * of its history. One without an id there is known by the path its history
 * names, which a scan of the folder reads in the background. A history file
 * another writer changed is read again. Reading a patch that has no history
 * creates none.
 */
export class HistoryStore {
    readonly writer: HistoryWriter;
    private readonly shorelineDir: string;
    private readonly contents: HistoryContents;
    private readonly identities: PatchIdentities;
    private readonly loaded = new Map<string, Loaded>();
    private readonly byId = new Map<string, Loaded>();
    private readonly untitled: UntitledHistories;
    private isScanned = false;
    /** Opens, moves and saves in order, so two files never take one history. */
    private work: Promise<unknown>;

    constructor(
        workspaceRoot: string,
        private readonly options: HistoryStoreOptions = {},
    ) {
        this.shorelineDir = path.join(workspaceRoot, '.shoreline');
        this.untitled = options.untitled ?? new Map();
        this.writer = new HistoryWriter(this.shorelineDir, (result) =>
            this.absorb(result),
        );
        this.contents = new HistoryContents(this.shorelineDir);
        this.identities = new PatchIdentities(workspaceRoot, this.contents);
        this.work = this.contents.scan().then(() => {
            this.isScanned = true;
        });
    }

    /**
     * The history of the patch at `filePath`, a file's absolute path or an
     * untitled buffer's id, created when it has none; null for a file outside
     * the workspace or not a patch.
     */
    async open(filePath: string): Promise<PatchHistory | null> {
        return (await this.find(filePath, true))?.history ?? null;
    }

    /**
     * The history of the patch at `filePath` and its records folded, those
     * not yet written and `extra`'s for it included; null while it has none.
     */
    async read(
        filePath: string,
        extra: (history: PatchHistory) => readonly HistoryRecord[] = () => [],
    ): Promise<{ history: PatchHistory; fold: HistoryFold } | null> {
        const loaded = await this.find(filePath, false);
        if (!loaded) {
            return null;
        }
        const { history } = loaded;
        const added = [
            ...this.writer.pending(history.historyId),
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

    /** Queues `record` for `history`'s file. An untitled buffer's holds it at once. */
    append(history: PatchHistory, record: PendingRecord): void {
        const untitled = this.untitledOf(history);
        if (untitled) {
            hold(
                untitled.loaded,
                typeof record === 'function' ? record() : record,
            );
            this.options.onChanged?.(untitled.id);
            return;
        }
        const loaded = this.byId.get(history.historyId);
        for (const lost of loaded?.missing.splice(0) ?? []) {
            this.writer.append(history.historyId, lost);
        }
        this.writer.append(history.historyId, record);
    }

    /** Tells listeners that what a view of `history` shows changed. */
    changed(history: PatchHistory): void {
        const untitled = this.untitledOf(history);
        if (untitled) {
            this.options.onChanged?.(untitled.id);
        } else {
            this.notify(history.historyId);
        }
    }

    /** Writes every queued record. */
    flush(): Promise<void> {
        return this.writer.flush();
    }

    /**
     * The id the header of the patch file at `absPath` is saved with, or null
     * when it gets none yet. A `fresh` file, first saved from an untitled
     * buffer, takes nothing from a file it replaces.
     */
    headerId(absPath: string, fresh: boolean): string | null {
        const rel = this.identities.relOf(absPath);
        if (fresh) {
            return rel === null ? null : newId();
        }
        const file = readPatchFile(absPath);
        if (rel === null) {
            return file?.id ?? null;
        }
        const loaded = this.loadedAt(rel, file);
        if (loaded) {
            return loaded.history.historyId;
        }
        return this.isScanned
            ? this.identities.identify(rel, file).historyId
            : (file?.id ?? null);
    }

    /**
     * Notes that untitled buffer `id` was saved as the patch file at
     * `absPath`: its history becomes that file's.
     */
    savedAs(id: string, absPath: string): Promise<void> {
        return this.inOrder(() => {
            const loaded = this.untitled.get(id);
            this.untitled.delete(id);
            const rel = this.identities.relOf(absPath);
            if (rel === null) {
                return;
            }
            this.loaded.delete(rel);
            if (!loaded) {
                return;
            }
            const { history, records } = loaded;
            history.historyId = readPatchFile(absPath)?.id ?? newId();
            loaded.header = history.historyId;
            this.loaded.set(rel, loaded);
            this.byId.set(history.historyId, loaded);
            const held = [...records.values()];
            this.write(
                loaded,
                this.contents.pathRecord(history.historyId, rel),
            );
            for (const record of held) {
                this.append(history, record);
            }
        });
    }

    /**
     * Notes that the file or folder at `fromAbs` moved to `toAbs`: every
     * history under it names its new path.
     */
    moved(fromAbs: string, toAbs: string): Promise<void> {
        return this.inOrder(() => {
            const from = this.identities.insideOf(fromAbs);
            const to = this.identities.insideOf(toAbs);
            if (from === null || to === null) {
                return;
            }
            for (const rel of [
                ...this.contents.byPath().keys(),
                ...this.loaded.keys(),
            ]) {
                if (
                    movedPath(rel, to, to) !== null &&
                    movedPath(rel, from, to) === null
                ) {
                    this.loaded.delete(rel);
                    this.identities.replaced.add(rel);
                }
            }
            for (const [rel, { historyId }] of this.contents.byPath()) {
                const next = movedPath(rel, from, to);
                if (next === null) {
                    continue;
                }
                this.identities.replaced.delete(next);
                const record = this.contents.pathRecord(historyId, next);
                const loaded = this.byId.get(historyId);
                if (loaded) {
                    this.write(loaded, record);
                } else {
                    this.writer.append(historyId, record);
                }
            }
            for (const [rel, loaded] of [...this.loaded]) {
                const next = movedPath(rel, from, to);
                if (next !== null) {
                    this.loaded.delete(rel);
                    this.loaded.set(next, loaded);
                }
            }
        });
    }

    /** Runs `task` once the folder is scanned and every earlier one is done. */
    private inOrder<T>(task: () => T | Promise<T>): Promise<T> {
        const result = this.work.then(task);
        this.work = result.catch(() => {});
        return result;
    }

    /** The untitled buffer whose history `history` is, or undefined for a file's. */
    private untitledOf(
        history: PatchHistory,
    ): { id: string; loaded: Loaded } | undefined {
        for (const [id, loaded] of this.untitled) {
            if (loaded.history === history) {
                return { id, loaded };
            }
        }
        return undefined;
    }

    /** The history of the patch at `filePath`; one is started for it only to `create`. */
    private async find(
        filePath: string,
        create: boolean,
    ): Promise<Loaded | null> {
        if (!isUntitled(filePath)) {
            return this.inOrder(() => this.findFile(filePath, create));
        }
        let loaded = this.untitled.get(filePath) ?? null;
        if (!loaded && create) {
            loaded = emptyHistory(newId(), null);
            this.untitled.set(filePath, loaded);
        }
        return loaded;
    }

    private async findFile(
        absPath: string,
        create: boolean,
    ): Promise<Loaded | null> {
        const rel = this.identities.relOf(absPath);
        if (rel === null) {
            return null;
        }
        const file = readPatchFile(absPath);
        const loaded =
            this.loadedAt(rel, file) ?? (await this.load(rel, file, create));
        if (!loaded) {
            return null;
        }
        const arrived = await this.refresh(loaded);
        if (arrived.length > 0) {
            const { history } = loaded;
            history.updateHead = headAfter(
                history.updateHead,
                foldOf(loaded),
                arrived,
                readPatchFile(absPath)?.text ?? null,
            );
        }
        return loaded;
    }

    /**
     * The history found before for `file`, at `rel`, unless another patch's
     * file has taken its place since.
     */
    private loadedAt(rel: string, file: PatchFile | null): Loaded | null {
        const loaded = this.loaded.get(rel);
        if (!loaded) {
            return null;
        }
        const id = file?.id ?? null;
        const isSame =
            id === null ||
            id === loaded.header ||
            id === loaded.history.historyId;
        return isSame ? loaded : null;
    }

    private async load(
        rel: string,
        file: PatchFile | null,
        create: boolean,
    ): Promise<Loaded | null> {
        if (!file) {
            return null;
        }
        let found = this.identities.identify(rel, file);
        if (!this.contents.has(found.historyId)) {
            // Another writer may have brought the file's history.
            await this.contents.scan();
            found = this.identities.identify(rel, file);
        }
        const { copyOf, historyId } = found;
        if (!create && !this.contents.has(historyId)) {
            return null;
        }
        this.identities.replaced.delete(rel);
        const held = this.byId.get(historyId);
        const loaded = held ?? emptyHistory(historyId, file.id);
        loaded.header = file.id;
        for (const [at, other] of this.loaded) {
            if (other === loaded) {
                this.loaded.delete(at);
            }
        }
        this.loaded.set(rel, loaded);
        this.byId.set(historyId, loaded);
        await this.refresh(loaded);
        const namesPath = [...loaded.records.values()].some(
            ({ t }) => t === 'path',
        );
        if (!namesPath || this.contents.pathOf(historyId) !== rel) {
            this.write(
                loaded,
                this.contents.pathRecord(historyId, rel, copyOf),
            );
        }
        if (!held) {
            loaded.history.updateHead = headIn(foldOf(loaded), file.text);
        }
        return loaded;
    }

    /** Queues `record` and holds it in memory at once, as it is already part of the history. */
    private write(loaded: Loaded, record: HistoryRecord): void {
        hold(loaded, record);
        this.contents.note(loaded.history.historyId, record);
        this.append(loaded.history, record);
    }

    /**
     * Reads the file again when another writer changed it, for the records
     * that writer added. Records it took out, as switching Git branches does,
     * stay in the history and are noted as missing from the file.
     */
    private async refresh(loaded: Loaded): Promise<HistoryRecord[]> {
        const { historyId } = loaded.history;
        const file = historyFilePath(this.shorelineDir, historyId);
        const now = await statOf(file);
        if (!loaded.stale && sameStamp(now, loaded.known)) {
            return [];
        }
        const pendingIds = () =>
            this.writer.pending(historyId).map(({ id }) => id);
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
            this.contents.note(historyId, record);
        }
        const onDisk = new Set(records.map(({ id }) => id));
        loaded.missing = [...loaded.records.values()].filter(
            ({ id }) => !onDisk.has(id) && !own.has(id),
        );
        loaded.known = known;
        loaded.stale = false;
        return arrived;
    }

    private notify(historyId: string): void {
        const rel = this.contents.pathOf(historyId);
        if (rel !== null) {
            this.options.onChanged?.(this.identities.absOf(rel));
        }
    }

    /**
     * Notes this store's own append: the file is current when nothing else
     * wrote to it before or during the append.
     */
    private absorb({
        after,
        records,
        historyId,
        sizeBefore,
        written,
    }: AppendResult) {
        for (const record of records) {
            this.contents.note(historyId, record);
        }
        this.notify(historyId);
        const loaded = this.byId.get(historyId);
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
