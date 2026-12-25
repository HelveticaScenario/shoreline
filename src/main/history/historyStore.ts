import path from 'node:path';
import { toUntitledSessionPath } from '../../shared/sessionPaths';
import { matchesOrUnder, remapPath } from '../session/sessionPathMaps';
import { readPatchFile, type PatchFile } from './historyFiles';
import type { HistoryFold } from './historyFold';
import { headAfter, headIn } from './historyHeads';
import { newId, type HistoryRecord } from './historyRecords';
import { HistoryContents } from './historyRenames';
import { HistoryWriter, type AppendResult } from './historyWriter';
import { OpenHistory, type PatchHistory } from './openHistory';
import { PatchIdentities } from './patchIdentities';

/** The histories of untitled buffers, by buffer id, kept in memory until they are saved. */
export type UntitledHistories = Map<string, OpenHistory>;

export interface HistoryStoreOptions {
    /** Called with a patch file's path, or an untitled buffer's id, once its history changes. */
    onChanged?: (filePath: string) => void;
    /** Shared by the stores of the workspaces the app opens, as untitled buffers stay open. */
    untitled?: UntitledHistories;
}

/** Whether `filePath` is an untitled buffer's id, which stands for its path. */
const isUntitled = (filePath: string): boolean =>
    toUntitledSessionPath(filePath) !== null;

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
    private readonly contents: HistoryContents;
    private readonly identities: PatchIdentities;
    private readonly loaded = new Map<string, OpenHistory>();
    private readonly byId = new Map<string, OpenHistory>();
    private readonly untitled: UntitledHistories;
    private isScanned = false;
    /** Opens, moves and saves in order, so two files never take one history. */
    private work: Promise<unknown>;

    constructor(
        workspaceRoot: string,
        private readonly options: HistoryStoreOptions = {},
    ) {
        const shorelineDir = path.join(workspaceRoot, '.shoreline');
        this.untitled = options.untitled ?? new Map();
        this.writer = new HistoryWriter(shorelineDir, (result) =>
            this.absorb(result),
        );
        this.contents = new HistoryContents(shorelineDir);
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
        return this.find(filePath, true);
    }

    /**
     * The history of the patch at `filePath` and its records folded, those
     * not yet written and `extra`'s for it included; null while it has none.
     */
    async read(
        filePath: string,
        extra: (history: PatchHistory) => readonly HistoryRecord[] = () => [],
    ): Promise<{ history: PatchHistory; fold: HistoryFold } | null> {
        const history = await this.find(filePath, false);
        if (!history) {
            return null;
        }
        const fold = history.foldWith([
            ...this.writer.pending(history.historyId),
            ...extra(history),
        ]);
        return { fold, history };
    }

    /** Queues `record` for `history`'s file. An untitled buffer's holds it at once. */
    append(history: PatchHistory, record: HistoryRecord): void {
        const untitled = this.untitledOf(history);
        if (untitled) {
            untitled.loaded.hold(record);
            this.options.onChanged?.(untitled.id);
            return;
        }
        const loaded = this.byId.get(history.historyId);
        for (const lost of loaded?.takeMissing() ?? []) {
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
            return loaded.historyId;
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
            const historyId = readPatchFile(absPath)?.id ?? newId();
            loaded.historyId = historyId;
            loaded.header = historyId;
            this.loaded.set(rel, loaded);
            this.byId.set(historyId, loaded);
            const held = loaded.held();
            this.write(loaded, this.contents.pathRecord(historyId, rel));
            for (const record of held) {
                this.append(loaded, record);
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
                if (matchesOrUnder(rel, to) && !matchesOrUnder(rel, from)) {
                    this.loaded.delete(rel);
                    this.identities.replaced.add(rel);
                }
            }
            for (const [rel, { historyId }] of this.contents.byPath()) {
                if (!matchesOrUnder(rel, from)) {
                    continue;
                }
                const next = remapPath(rel, from, to);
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
                if (matchesOrUnder(rel, from)) {
                    this.loaded.delete(rel);
                    this.loaded.set(remapPath(rel, from, to), loaded);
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
    ): { id: string; loaded: OpenHistory } | undefined {
        for (const [id, loaded] of this.untitled) {
            if (loaded === history) {
                return { id, loaded };
            }
        }
        return undefined;
    }

    /** The history of the patch at `filePath`; one is started for it only to `create`. */
    private async find(
        filePath: string,
        create: boolean,
    ): Promise<OpenHistory | null> {
        if (!isUntitled(filePath)) {
            return this.inOrder(() => this.findFile(filePath, create));
        }
        let loaded = this.untitled.get(filePath) ?? null;
        if (!loaded && create) {
            loaded = new OpenHistory(newId(), null);
            this.untitled.set(filePath, loaded);
        }
        return loaded;
    }

    private async findFile(
        absPath: string,
        create: boolean,
    ): Promise<OpenHistory | null> {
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
            loaded.updateHead = headAfter(
                loaded.updateHead,
                loaded.fold,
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
    private loadedAt(rel: string, file: PatchFile | null): OpenHistory | null {
        const loaded = this.loaded.get(rel);
        if (!loaded) {
            return null;
        }
        const id = file?.id ?? null;
        const isSame =
            id === null || id === loaded.header || id === loaded.historyId;
        return isSame ? loaded : null;
    }

    private async load(
        rel: string,
        file: PatchFile | null,
        create: boolean,
    ): Promise<OpenHistory | null> {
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
        const loaded = held ?? new OpenHistory(historyId, file.id);
        loaded.header = file.id;
        for (const [at, other] of this.loaded) {
            if (other === loaded) {
                this.loaded.delete(at);
            }
        }
        this.loaded.set(rel, loaded);
        this.byId.set(historyId, loaded);
        await this.refresh(loaded);
        if (!loaded.namesPath || this.contents.pathOf(historyId) !== rel) {
            this.write(
                loaded,
                this.contents.pathRecord(historyId, rel, copyOf),
            );
        }
        if (!held) {
            loaded.updateHead = headIn(loaded.fold, file.text);
        }
        return loaded;
    }

    /** Queues `record` and holds it in memory at once, as it is already part of the history. */
    private write(loaded: OpenHistory, record: HistoryRecord): void {
        loaded.hold(record);
        this.contents.note(loaded.historyId, record);
        this.append(loaded, record);
    }

    /** Reads what another writer added to `loaded`'s file since it was last read. */
    private async refresh(loaded: OpenHistory): Promise<HistoryRecord[]> {
        const arrived = await loaded.refresh(this.writer);
        for (const record of arrived) {
            this.contents.note(loaded.historyId, record);
        }
        return arrived;
    }

    private notify(historyId: string): void {
        const rel = this.contents.pathOf(historyId);
        if (rel !== null) {
            this.options.onChanged?.(this.identities.absOf(rel));
        }
    }

    /** Notes this store's own append. */
    private absorb(result: AppendResult): void {
        const { historyId, records } = result;
        for (const record of records) {
            this.contents.note(historyId, record);
        }
        this.notify(historyId);
        this.byId.get(historyId)?.appended(result);
    }
}
