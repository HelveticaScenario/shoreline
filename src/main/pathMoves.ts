/** Thrown when a file or folder moved away while a move of it waited. */
export class MovedAwayError extends Error {
    constructor() {
        super('It moved to another folder in the meantime. Try again.');
    }
}

interface Running {
    from: string;
    to: string;
    /** Resolves to whether the entry moved. */
    done: Promise<boolean>;
}

/**
 * Keeps saves and moves of the same files apart. A save asked for while its
 * file moves is written where the file ends up, and a move waits for the saves
 * already writing what it takes along. A move also waits for the ones already
 * running in the same folders, since moving a folder to another drive deletes
 * whatever is in the old one once its copy is done.
 */
export class PathMoves {
    private readonly moves = new Set<Running>();
    private readonly writes = new Map<Promise<unknown>, string>();

    /** `remap` gives the path a file has once `from` moves to `to`. */
    constructor(
        private readonly remap: (
            file: string,
            from: string,
            to: string,
        ) => string,
    ) {}

    /** Runs `move`, which takes the file or folder `from` to `to`. Throws
     *  `MovedAwayError` when a move it waited for took either path along. */
    async move<T>(
        from: string,
        to: string,
        move: () => Promise<T>,
    ): Promise<T> {
        const writing = [...this.writes]
            .filter(([, file]) => this.remap(file, from, to) !== file)
            .map(([write]) => write);
        const earlier = [...this.moves].filter((running) =>
            [running.from, running.to].some(
                (path) => this.overlaps(path, from) || this.overlaps(path, to),
            ),
        );
        const moved = (async () => {
            await Promise.all([
                Promise.allSettled(writing),
                ...earlier.map(async (running) => {
                    if (
                        (await running.done) &&
                        (this.takes(running, from) || this.takes(running, to))
                    ) {
                        throw new MovedAwayError();
                    }
                }),
            ]);
            return move();
        })();
        const running: Running = {
            done: moved.then(
                () => true,
                () => false,
            ),
            from,
            to,
        };
        this.moves.add(running);
        try {
            return await moved;
        } finally {
            this.moves.delete(running);
        }
    }

    /** Runs `write` with the path `file` has once no move holds it. */
    async write<T>(
        file: string,
        write: (file: string) => T | Promise<T>,
    ): Promise<T> {
        let path = file;
        let running = this.moveOf(path);
        while (running) {
            const { done, from, to } = running;
            if (await done) {
                path = this.remap(path, from, to);
            }
            this.moves.delete(running);
            running = this.moveOf(path);
        }
        const written = (async () => write(path))();
        this.writes.set(written, path);
        try {
            return await written;
        } finally {
            this.writes.delete(written);
        }
    }

    private moveOf(file: string): Running | undefined {
        return [...this.moves].find((running) => this.takes(running, file));
    }

    /** Whether `file` is what `running` moves, or inside it. */
    private takes({ from, to }: Running, file: string): boolean {
        return this.remap(file, from, to) !== file;
    }

    /** Whether one path is the other, or a folder holding it. */
    private overlaps(a: string, b: string): boolean {
        const holds = (folder: string, file: string) =>
            this.remap(file, folder, `${folder}.moved`) !== file;
        return holds(a, b) || holds(b, a);
    }
}
