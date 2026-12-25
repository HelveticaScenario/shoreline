import { isSamePath, toUntitledSessionPath } from '../../shared/sessionPaths';
import { movedFile } from './historyRenames';

/** Where a run submitted to the engine came from. */
export interface SubmittedRunOrigin {
    sourceId: string | null;
    /** The patch file of the buffer run, absolute; none for an untitled buffer. */
    filePath?: string;
    /** The id of the session peer who sent the run. */
    senderId?: string;
}

/** A run on its way to the engine. */
interface StartingRun {
    /** The buffer it is of, when known. */
    sourceId: string | null;
    /** The patch it is of: its file, or an untitled buffer's id; null once that closed. */
    file: string | null;
    /** Settles once the engine took it, or it failed. */
    settled: Promise<unknown>;
}

/** Which patch each run is of and who sent it, as its buffer is saved and its file moves. */
export class RunOrigins {
    /** The id of the last run the engine took. */
    lastSubmitted = 0;
    /** The patch file of each buffer, by source id; an untitled buffer's id stands for its file. */
    private readonly files = new Map<string, string>();
    /** The name of the player who sent each run still to land, by update id. */
    private readonly senders = new Map<number, string | undefined>();
    private starting: StartingRun | null = null;
    private readonly submissionWaits = new Set<() => void>();

    /** Notes that the engine took run `updateId` from `origin`, sent by the player named `sender`. */
    submitted(
        updateId: number,
        { filePath, sourceId }: SubmittedRunOrigin,
        sender: string | undefined,
    ): void {
        this.lastSubmitted = Math.max(this.lastSubmitted, updateId);
        if (sourceId !== null) {
            // The buffer may have been saved, moved or closed since the run
            // started.
            const file =
                this.starting?.sourceId === sourceId
                    ? this.starting.file
                    : (filePath ?? sourceId);
            if (file === null) {
                this.files.delete(sourceId);
            } else {
                this.files.set(sourceId, file);
            }
        }
        for (const taken of this.submissionWaits) {
            taken();
        }
        this.senders.set(updateId, sender);
    }

    /**
     * Notes that `run`, of the patch at `file` in buffer `sourceId`, is on its
     * way to the engine.
     */
    start(file: string, run: Promise<unknown>, sourceId: string | null): void {
        const starting: StartingRun = {
            file,
            settled: run
                .catch(() => {})
                .then(() => {
                    if (this.starting === starting) {
                        this.starting = null;
                    }
                }),
            sourceId,
        };
        this.starting = starting;
    }

    /** The run of the patch at `file` on its way to the engine, which settles once it got there or failed. */
    startingOf(file: string): Promise<unknown> | null {
        return this.starting?.file && isSamePath(this.starting.file, file)
            ? this.starting.settled
            : null;
    }

    /** Settles once the engine takes a run, or after `ms` without one. */
    nextSubmission(ms: number): Promise<void> {
        return new Promise((resolve) => {
            const done = () => {
                clearTimeout(timer);
                this.submissionWaits.delete(done);
                resolve();
            };
            const timer = setTimeout(done, ms);
            this.submissionWaits.add(done);
        });
    }

    /** The patch file, or untitled buffer's id, of the runs from buffer `sourceId`. */
    fileOf(sourceId: string | null | undefined): string | null {
        return (sourceId && this.files.get(sourceId)) || null;
    }

    /** Who sent run `updateId`, which landed; no run before it can land any more. */
    landedSender(updateId: number): string | undefined {
        for (const id of this.senders.keys()) {
            if (id < updateId) {
                this.senders.delete(id);
            }
        }
        return this.senders.get(updateId);
    }

    /** Notes that untitled buffer `sourceId` was saved as the file at `absPath`. */
    untitledSaved(sourceId: string, absPath: string): void {
        // An id whose buffer has a file belongs to that file: a new untitled
        // buffer takes the lowest id no open buffer has, and has not run.
        if (this.files.get(sourceId) === sourceId) {
            this.files.set(sourceId, absPath);
        }
        if (this.starting?.file === sourceId) {
            this.starting.file = absPath;
        }
    }

    /** Notes that untitled buffer `sourceId` closed: its runs still to land are no patch's. */
    untitledClosed(sourceId: string): void {
        if (this.files.get(sourceId) === sourceId) {
            this.files.delete(sourceId);
        }
        if (this.starting?.file === sourceId) {
            this.starting.file = null;
        }
    }

    /** Notes that of the untitled buffers, only those in `kept` are still open. */
    untitledReopened(kept: readonly string[]): void {
        for (const file of [...this.files.values(), this.starting?.file]) {
            if (file && toUntitledSessionPath(file) && !kept.includes(file)) {
                this.untitledClosed(file);
            }
        }
    }

    /** Notes that the file or folder at `fromAbs` moved to `toAbs`. */
    moved(fromAbs: string, toAbs: string): void {
        for (const [sourceId, file] of this.files) {
            this.files.set(sourceId, movedFile(file, fromAbs, toAbs) ?? file);
        }
        if (this.starting?.file) {
            this.starting.file =
                movedFile(this.starting.file, fromAbs, toAbs) ??
                this.starting.file;
        }
    }
}
