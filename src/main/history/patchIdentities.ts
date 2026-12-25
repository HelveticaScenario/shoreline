import fs from 'node:fs';
import path from 'node:path';
import { isPatchPath } from '../../shared/patchFiles';
import { remapPath } from '../session/sessionPathMaps';
import { readPatchFile, type PatchFile } from './historyFiles';
import { historyIdOf, newId } from './historyRecords';
import type { HistoryContents } from './historyRenames';

/** A file or folder moved on disk, its paths relative to the workspace. */
interface Move {
    from: string;
    to: string;
}

/** Which history each patch file of a workspace folder has. */
export class PatchIdentities {
    /**
     * Paths whose file a move replaced: the history naming one is of the
     * file that is gone, not of the one there.
     */
    readonly replaced = new Set<string>();

    /**
     * The ids of files just saved from untitled buffers, whose histories are
     * not theirs yet. Until then the histories know the file such a save
     * replaced, which is gone.
     */
    private readonly unclaimed = new Set<string>();

    /**
     * Moves the histories do not follow yet, oldest first. A path they name
     * is where its file was before these.
     */
    private readonly moves: Move[] = [];

    /** The workspace folder with links resolved, as session saves name it. */
    private readonly realRoot: string;

    constructor(
        private readonly workspaceRoot: string,
        private readonly contents: HistoryContents,
    ) {
        try {
            this.realRoot = fs.realpathSync(workspaceRoot);
        } catch {
            this.realRoot = workspaceRoot;
        }
    }

    /**
     * Notes a move on disk at once. The function it returns says that the
     * histories follow it.
     */
    startMove(move: Move): () => void {
        this.moves.push(move);
        return () => {
            this.moves.splice(this.moves.indexOf(move), 1);
        };
    }

    /** An id for the header of a file about to be saved from an untitled buffer. */
    freshId(): string {
        const id = newId();
        this.unclaimed.add(id);
        return id;
    }

    /** Notes that the file whose header holds `freshId` has its buffer's history, if any. */
    claimed(freshId: string): void {
        this.unclaimed.delete(freshId);
    }

    /** Whether the histories follow every move on disk. */
    get isSettled(): boolean {
        return this.moves.length === 0;
    }

    /** The patch file the histories know at `rel`, or null when it is gone or unreadable. */
    fileAt(rel: string): PatchFile | null {
        const file = readPatchFile(this.absOf(this.placeOf(rel)));
        return file?.id && this.unclaimed.has(file.id) ? null : file;
    }

    /** Where in the workspace the patch the histories know at `rel` is on disk. */
    placeOf(rel: string): string {
        return this.moves.reduce(
            (place, { from, to }) => remapPath(place, from, to),
            rel,
        );
    }

    /**
     * The id of the history of `file`, at `rel`, which may not exist yet: the
     * one in its header, or that of the history naming its path when it has
     * none. A copy of a file still there gets one of its own, and `copyOf`
     * then says whose id its header holds until it is saved.
     */
    identify(
        rel: string,
        file: PatchFile | null,
    ): { historyId: string; copyOf?: string } {
        const named = this.replaced.has(rel) ? null : this.contents.at(rel);
        if (!file?.id) {
            return {
                historyId:
                    named?.historyId ??
                    (file ? this.newHistoryId(rel, file.text) : newId()),
            };
        }
        if (named?.copyOf === file.id) {
            return { historyId: named.historyId };
        }
        return this.isCopy(rel, file.id)
            ? { copyOf: file.id, historyId: newId() }
            : { historyId: file.id };
    }

    /** Whether the file at `rel`, whose header holds `id`, is a copy of the one its history names. */
    private isCopy(rel: string, id: string): boolean {
        const at = this.contents.pathOf(id);
        if (at === null || at === rel) {
            return false;
        }
        if (this.fileAt(at)?.id !== id) {
            return false;
        }
        // One file has two spellings where case is ignored.
        const [a, b] = [at, rel].map((p) =>
            fs.statSync(this.absOf(this.placeOf(p))),
        );
        return a.ino !== b.ino || a.dev !== b.dev;
    }

    /**
     * The id of a new history for the file at `rel` holding `text`: one other
     * machines derive too, unless a file since renamed away from `rel` has it.
     */
    private newHistoryId(rel: string, text: string): string {
        const derived = historyIdOf(rel, text);
        return this.contents.pathOf(derived) === null ? derived : newId();
    }

    /** `absPath` relative to the workspace when it is a patch in it, or null. */
    relOf(absPath: string): string | null {
        return isPatchPath(absPath) ? this.insideOf(absPath) : null;
    }

    /** `absPath` relative to the workspace, `/`-separated, or null outside it and in `.shoreline`. */
    insideOf(absPath: string): string | null {
        if (!path.isAbsolute(absPath)) {
            return null;
        }
        const parts = [this.workspaceRoot, this.realRoot]
            .map((root) => path.relative(root, absPath))
            .find((rel) => !path.isAbsolute(rel) && !/^\.\.($|[\\/])/.test(rel))
            ?.split(path.sep);
        return !parts || parts[0] === '' || parts[0] === '.shoreline'
            ? null
            : parts.join('/');
    }

    absOf(rel: string): string {
        return path.join(this.workspaceRoot, ...rel.split('/'));
    }
}
