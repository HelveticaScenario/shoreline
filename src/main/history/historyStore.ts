import path from 'node:path';
import {
    matchesOrUnder,
    remapMapKeys,
    remapPath,
} from '../session/sessionPathMaps';
import { readPatchFile, unlessFailed, type PatchFile } from './historyFiles';
import type { HistoryFold } from './historyFold';
import { headHolding } from './historyHeads';
import type { HistoryRecord } from './historyRecords';
import { HistoryContents, type NamedPath } from './historyRenames';
import { HistoryWriter } from './historyWriter';
import { OpenHistory, type PatchHistory } from './openHistory';
import { PatchIdentities } from './patchIdentities';
import { TaskQueue } from './taskQueue';

export interface HistoryStoreOptions {
    /** Called with a patch file's path once its history changes. */
    onChanged?: (filePath: string) => void;
}

/**
 * The patch histories of one folder, in its `.shoreline/history/<id>.jsonl`
 * files. A patch file's header holds the id of its history. One without an
 * id there, or no longer there, is known by the path its history names, which
 * a scan of the folder reads in the background. A history file another writer
 * changed is read again. Reading a patch that has no history creates none.
 */
export class HistoryStore {
    readonly writer: HistoryWriter;
    private readonly contents: HistoryContents;
    private readonly identities: PatchIdentities;
    private readonly loaded = new Map<string, OpenHistory>();
    private readonly byId = new Map<string, OpenHistory>();
    /**
     * The text the buffer of each patch not in `loaded` started from, by
     * where its file is now, when the file does not hold it.
     */
    private readonly startTexts = new Map<string, string>();
    /** The history being read before it goes in `loaded`, and the path of its patch. */
    private opening: { historyId: string; rel: string } | null = null;
    private isScanned = false;
    /** Opens, moves and saves in order, so two files never take one history. */
    private readonly tasks = new TaskQueue();

    constructor(
        readonly root: string,
        private readonly options: HistoryStoreOptions = {},
    ) {
        const shorelineDir = path.join(root, '.shoreline');
        this.writer = new HistoryWriter(shorelineDir, (historyId, append) => {
            this.contents.appended(historyId, append);
            this.byId.get(historyId)?.appended(append);
        });
        this.contents = new HistoryContents(shorelineDir);
        this.identities = new PatchIdentities(root, this.contents);
        void this.tasks.run(() => this.scan());
    }

    private async scan(): Promise<void> {
        await this.contents.scan();
        this.isScanned = true;
    }

    /**
     * The history of the patch file at `filePath`, created when it has none;
     * null for a file outside the folder or not a patch. The patch file may
     * be gone, and what cannot be read of the history is left out.
     */
    open(filePath: string): Promise<OpenHistory | null> {
        return this.tasks.run(() => this.find(filePath, true));
    }

    /**
     * The history of the patch file at `filePath` and its records folded,
     * those not yet written and `extra`'s for it included; null while it has
     * none. Rejects when it cannot be read.
     */
    async read(
        filePath: string,
        extra: (history: PatchHistory) => readonly HistoryRecord[] = () => [],
    ): Promise<{ history: OpenHistory; fold: HistoryFold } | null> {
        const history = await this.tasks.run(() => this.find(filePath, false));
        return history && { fold: history.foldWith(extra(history)), history };
    }

    /** Whether `history` is one of this folder's. */
    holds(history: PatchHistory): boolean {
        return this.byId.get(history.historyId) === history;
    }

    /** Adds `record` to `history`, one of this folder's, and queues it for its file. */
    append(history: PatchHistory, record: HistoryRecord): void {
        this.add(history.historyId, record);
        this.changed(history);
    }

    /** Tells listeners that what a view of `history` shows changed. */
    changed({ historyId }: PatchHistory): void {
        const rel = this.contents.pathOf(historyId);
        if (rel !== null) {
            this.options.onChanged?.(this.identities.absOf(rel));
        }
    }

    /** Writes every queued record. */
    flush(): Promise<void> {
        return this.writer.flush();
    }

    /**
     * The id the header of the patch file at `absPath` is saved with, or null
     * when it gets none yet, as while histories still follow moved files. A
     * `fresh` file, first saved from an untitled buffer, takes nothing from a
     * file it replaces.
     */
    headerId(absPath: string, fresh: boolean): string | null {
        const rel = this.identities.relOf(absPath);
        if (fresh) {
            return rel === null ? null : this.identities.freshId();
        }
        const file = readPatchFile(absPath);
        if (rel === null) {
            return file?.id ?? null;
        }
        if (file) {
            // The save replaces it in the file.
            this.startFrom(absPath, file.text);
        }
        if (!this.isScanned || !this.identities.isSettled) {
            return file?.id ?? null;
        }
        const opening = this.opening?.rel === rel ? this.opening : null;
        const found =
            this.loadedAt(rel, file) ??
            opening ??
            this.identities.identify(rel, file);
        return found.historyId;
    }

    /**
     * Notes that the buffer of the patch at `absPath` started from `text`:
     * unless its history was read before, the next run goes on from there.
     * The first text noted stands.
     */
    startFrom(absPath: string, text: string): void {
        const rel = this.identities.relOf(absPath);
        if (
            rel !== null &&
            !this.loaded.has(rel) &&
            !this.startTexts.has(rel)
        ) {
            this.startTexts.set(rel, text);
        }
    }

    /**
     * Makes `history`, of another folder until now, that of the patch file at
     * `absPath`, whose header was just saved with `headerId`. Without one the
     * file has none, whatever file it replaced.
     */
    adopt(
        absPath: string,
        headerId: string,
        history: OpenHistory | null,
    ): Promise<void> {
        return this.tasks.run(() => {
            this.identities.claimed(headerId);
            const rel = this.identities.relOf(absPath);
            if (rel === null) {
                return;
            }
            this.loaded.delete(rel);
            if (!history) {
                return;
            }
            history.moveTo(headerId);
            this.loaded.set(rel, history);
            this.byId.set(headerId, history);
            this.add(headerId, this.contents.pathRecord(headerId, rel));
            this.changed(history);
        });
    }

    /**
     * Lets go of the history of the patch file at `filePath`, which was saved
     * as `absPath` in another folder with `headerId` in its header. Its own
     * file stays, naming that one, until it is removed. Null when it has none.
     */
    release(
        filePath: string,
        absPath: string,
        headerId: string,
    ): Promise<OpenHistory | null> {
        return this.tasks.run(async () => {
            const rel = this.identities.relOf(filePath);
            const named = rel === null ? null : this.contents.at(rel);
            if (!named) {
                return null;
            }
            const { historyId, path: at } = named;
            const history = await this.find(filePath, true);
            this.add(
                historyId,
                this.contents.pathRecord(historyId, absPath, headerId),
            );
            this.loaded.delete(at);
            this.byId.delete(historyId);
            await this.flush();
            return history;
        });
    }

    /** The path each released history names, whose `copyOf` is its new id. */
    released(): Promise<NamedPath[]> {
        return this.tasks.run(() =>
            this.contents.paths().filter(({ path: at }) => path.isAbsolute(at)),
        );
    }

    /**
     * Adds what history `historyId`, of the patch file at `absPath`, lacks of
     * history file `file`. False while that fails, or outside the folder.
     */
    take(historyId: string, absPath: string, file: string): Promise<boolean> {
        return this.tasks.run(async () => {
            if (this.identities.relOf(absPath) === null) {
                return false;
            }
            this.contents.noteAll(historyId, []);
            return this.writer.take(historyId, file);
        });
    }

    /** Deletes the histories of the patch files `isGone` says so of. */
    forget(isGone: (absPath: string) => boolean): Promise<void> {
        return this.tasks.run(async () => {
            for (const { historyId, path: rel } of this.contents.paths()) {
                if (isGone(this.identities.absOf(rel))) {
                    this.loaded.delete(rel);
                    this.byId.delete(historyId);
                    await this.remove(historyId);
                }
            }
        });
    }

    /** Deletes history `historyId`. */
    async remove(historyId: string): Promise<void> {
        this.contents.forget(historyId);
        await this.writer.remove(historyId);
    }

    /**
     * Notes at once that the file or folder at `fromAbs` moved to `toAbs`.
     * The task it returns makes every history under it name its new path, and
     * runs after what was to be recorded of the old one.
     */
    moved(fromAbs: string, toAbs: string): () => Promise<void> {
        const from = this.identities.insideOf(fromAbs);
        const to = this.identities.insideOf(toAbs);
        if (from === null || to === null) {
            return async () => {};
        }
        const settle = this.identities.startMove({ from, to });
        remapMapKeys(this.startTexts, from, to);
        return () =>
            this.tasks.run(() => {
                settle();
                this.move(from, to);
            });
    }

    private move(from: string, to: string): void {
        const named = [...this.contents.byPath()];
        for (const rel of [...named.map(([at]) => at), ...this.loaded.keys()]) {
            if (matchesOrUnder(rel, to) && !matchesOrUnder(rel, from)) {
                this.loaded.delete(rel);
                this.identities.replaced.add(rel);
            }
        }
        for (const [rel, { historyId }] of named) {
            if (matchesOrUnder(rel, from)) {
                const next = remapPath(rel, from, to);
                this.identities.replaced.delete(next);
                this.add(historyId, this.contents.pathRecord(historyId, next));
            }
        }
        remapMapKeys(this.loaded, from, to);
    }

    /**
     * The history of the patch file at `absPath`. To `create`, as recording
     * does, one is started for it, and what cannot be read is left out.
     */
    private async find(
        absPath: string,
        create: boolean,
    ): Promise<OpenHistory | null> {
        const rel = this.identities.relOf(absPath);
        if (rel === null) {
            return null;
        }
        const file = this.identities.fileAt(rel);
        const history =
            this.loadedAt(rel, file) ?? (await this.load(rel, create));
        if (!history) {
            return null;
        }
        this.startTexts.delete(this.identities.placeOf(rel));
        const arrived = await this.refresh(history, create);
        history.follow(
            arrived.length > 0 ? this.identities.fileAt(rel) : file,
            arrived,
        );
        return history;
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
        create: boolean,
    ): Promise<OpenHistory | null> {
        let file = this.identities.fileAt(rel);
        let found = this.identities.identify(rel, file);
        if (!this.contents.has(found.historyId)) {
            // Another writer may have brought the file's history. The file
            // may be saved meanwhile.
            await unlessFailed(this.scan(), create);
            file = this.identities.fileAt(rel);
            found = this.identities.identify(rel, file);
        }
        const open = this.loaded.get(rel);
        if (file?.id && open?.header === null && !this.contents.has(file.id)) {
            // The patch played before its header was there to see.
            found = { copyOf: file.id, historyId: open.historyId };
        }
        const { copyOf, historyId } = found;
        if (!create && !this.contents.has(historyId)) {
            return null;
        }
        const held = this.byId.get(historyId);
        const history = held ?? new OpenHistory(historyId);
        if (!held) {
            this.opening = { historyId, rel };
            try {
                await this.refresh(history, create);
            } finally {
                this.opening = null;
            }
        }
        this.identities.replaced.delete(rel);
        for (const [at, other] of this.loaded) {
            if (other === history) {
                this.loaded.delete(at);
            }
        }
        this.loaded.set(rel, history);
        this.byId.set(historyId, history);
        if (
            copyOf !== undefined ||
            !history.namesPath ||
            this.contents.pathOf(historyId) !== rel
        ) {
            this.add(
                historyId,
                this.contents.pathRecord(historyId, rel, copyOf),
            );
        }
        if (!held) {
            const startText = this.startTexts.get(this.identities.placeOf(rel));
            history.updateHead = headHolding(
                history.fold,
                startText ?? file?.text ?? null,
            );
        }
        return history;
    }

    /** Adds `record` to history `historyId`, open or not, and queues it for its file. */
    private add(historyId: string, record: HistoryRecord): void {
        this.contents.note(historyId, record);
        const history = this.byId.get(historyId);
        if (history) {
            history.append(this.writer, record);
        } else {
            this.writer.append(historyId, record);
        }
    }

    /**
     * Reads what another writer added to `history`'s file since it was last
     * read; to `create`, nothing while that fails.
     */
    private async refresh(
        history: OpenHistory,
        create: boolean,
    ): Promise<HistoryRecord[]> {
        const arrived =
            (await unlessFailed(history.refresh(this.writer), create)) ?? [];
        if (arrived.length > 0) {
            this.contents.noteAll(history.historyId, arrived);
        }
        return arrived;
    }
}
