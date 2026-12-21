import fs from 'node:fs';
import path from 'node:path';
import { isPatchPath } from '../../shared/patchFiles';
import {
    readHistoryFile,
    readPatchText,
    statOf,
    type FileStamp,
} from './historyFiles';
import { compareStamps } from '../../shared/historyOrder';
import { foldHistory, type HistoryFold } from './historyFold';
import {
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
export interface PatchHistory {
    readonly rootId: string;
    /** The update the next update follows, and the text it plays. */
    updateHead: { id: string; src: string } | null;
    /** The save the next save follows. */
    saveHead: string | null;
}

interface Loaded {
    history: PatchHistory;
    /** Every record read or written, by id. */
    records: Map<string, HistoryRecord>;
    /** `records` folded, until they next change. */
    fold: HistoryFold | null;
    /** The file's size and mtime as last read or appended by this store; null before it exists. */
    known: FileStamp | null;
    /** Another writer appended since `known`, so the file is read again before use. */
    stale: boolean;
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
 * background for the path each history names, opens a patch's history on
 * first use, creating its root from the file's text when it has none, follows
 * the files' renames, and reads a history file again once another writer
 * appended to it.
 */
export class HistoryStore {
    readonly writer: HistoryWriter;
    private readonly shorelineDir: string;
    /** The root id of each workspace-relative patch path with a history. */
    private readonly index = new Map<string, string>();
    private readonly contents = new HistoryContents();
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
        this.scanned = this.scan();
    }

    /**
     * The history of the patch file at `absPath`, created on first use; null
     * for a file outside the workspace or not a patch.
     */
    async open(absPath: string): Promise<PatchHistory | null> {
        return (await this.openLoaded(absPath))?.history ?? null;
    }

    /**
     * The history of the patch file at `absPath` and its records folded,
     * those not yet written and `extra`'s for it included.
     */
    async read(
        absPath: string,
        extra: (history: PatchHistory) => readonly HistoryRecord[] = () => [],
    ): Promise<{ history: PatchHistory; fold: HistoryFold } | null> {
        const loaded = await this.openLoaded(absPath);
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
        // Files the move replaced are gone, so their histories leave the path.
        for (const held of [this.index, this.loaded]) {
            for (const rel of [...held.keys()]) {
                if (
                    movedPath(rel, to, to) !== null &&
                    movedPath(rel, from, to) === null
                ) {
                    held.delete(rel);
                }
            }
        }
        for (const [rel, rootId] of [...this.index]) {
            const next = movedPath(rel, from, to);
            if (next === null) {
                continue;
            }
            this.index.delete(rel);
            this.index.set(next, rootId);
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

    private async openLoaded(absPath: string): Promise<Loaded | null> {
        await this.scanned;
        const rel = this.relOf(absPath);
        if (rel === null || !isPatchPath(rel)) {
            return null;
        }
        let loading = this.loaded.get(rel);
        if (!loading) {
            loading = this.load(rel, absPath);
            this.loaded.set(rel, loading);
        }
        let loaded: Loaded | null = null;
        try {
            loaded = await loading;
        } finally {
            // A file that is missing or unreadable is looked up again next time.
            if (!loaded && this.loaded.get(rel) === loading) {
                this.loaded.delete(rel);
            }
        }
        if (loaded) {
            await this.refresh(loaded);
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

    private async scan(): Promise<void> {
        const dir = path.join(this.shorelineDir, 'history');
        let names: string[];
        try {
            names = await fs.promises.readdir(dir);
        } catch {
            return;
        }
        const newest = new Map<string, { rootId: string; last: PathRecord }>();
        for (const name of names.filter((n) => n.endsWith('.jsonl'))) {
            const rootId = name.slice(0, -'.jsonl'.length);
            const { records } = await readHistoryFile(path.join(dir, name));
            for (const record of records) {
                this.contents.note(rootId, record);
            }
            const last = records
                .filter((r): r is PathRecord => r.t === 'path')
                .sort(compareStamps)
                .at(-1);
            const held = last && newest.get(last.path);
            if (last && (!held || compareStamps(held.last, last) < 0)) {
                newest.set(last.path, { last, rootId });
            }
        }
        for (const [rel, { rootId }] of newest) {
            this.index.set(rel, rootId);
        }
    }

    private async load(rel: string, absPath: string): Promise<Loaded | null> {
        const diskText = await this.readText(absPath);
        let rootId = this.index.get(rel);
        let adopted: { rootId: string; record: PathRecord } | null = null;
        if (rootId === undefined) {
            if (diskText === null) {
                return null;
            }
            adopted = await this.adoptRenamed(rel, diskText);
            rootId = adopted ? adopted.rootId : rootIdOf(rel, diskText);
        }
        const held = this.byRoot.get(rootId);
        const loaded: Loaded = held ?? {
            history: { rootId, saveHead: null, updateHead: null },
            fold: null,
            known: null,
            records: new Map(),
            stale: true,
        };
        this.byRoot.set(rootId, loaded);
        this.index.set(rel, rootId);
        await this.refresh(loaded);
        if (!loaded.records.has(rootId) && diskText !== null) {
            this.write(loaded, {
                facets: [],
                id: rootId,
                p: [],
                src: diskText,
                t: 'u',
                ts: Date.now(),
            });
        }
        if (adopted) {
            this.write(loaded, adopted.record);
        }
        if (foldOf(loaded).path !== rel) {
            this.write(loaded, this.contents.pathRecord(rootId, rel));
        }
        if (!held) {
            this.pickHeads(loaded, diskText);
        }
        return loaded;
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
            if (from !== null && this.index.get(from) === rootId) {
                this.index.delete(from);
                this.loaded.delete(from);
            }
            this.index.set(rel, rootId);
            return { record: this.contents.pathRecord(rootId, rel), rootId };
        });
        this.adopting = adopted.catch(() => {});
        return adopted;
    }

    /** Queues `record` and holds it in memory at once, as it is already part of the history. */
    private write(loaded: Loaded, record: HistoryRecord): void {
        hold(loaded, record);
        this.contents.note(loaded.history.rootId, record);
        this.writer.append(loaded.history.rootId, record);
    }

    /**
     * The update head is the tip playing the file's text, else the newest
     * tip; the save head likewise among the save tips.
     */
    private pickHeads(loaded: Loaded, diskText: string | null): void {
        const fold = foldOf(loaded);
        const pick = <T extends { src: string }>(
            tips: readonly string[],
            nodes: ReadonlyMap<string, T>,
        ) => tips.find((id) => nodes.get(id)!.src === diskText) ?? tips.at(-1);
        const update = pick(fold.updateTips, fold.updates);
        loaded.history.updateHead = update
            ? { id: update, src: fold.updates.get(update)!.src }
            : null;
        loaded.history.saveHead = pick(fold.saveTips, fold.saves) ?? null;
    }

    /** Reads the file again when another writer appended to it. */
    private async refresh(loaded: Loaded): Promise<void> {
        const { rootId } = loaded.history;
        const file = historyFilePath(this.shorelineDir, rootId);
        const now = await statOf(file);
        if (
            !loaded.stale &&
            now?.size === loaded.known?.size &&
            now?.mtimeMs === loaded.known?.mtimeMs
        ) {
            return;
        }
        const { known, records } = await readHistoryFile(file);
        for (const record of records) {
            hold(loaded, record);
            this.contents.note(rootId, record);
        }
        loaded.known = known;
        loaded.stale = false;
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
