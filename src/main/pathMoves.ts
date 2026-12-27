interface Running {
    from: string;
    to: string;
    /** Resolves to whether the entry moved. */
    done: Promise<boolean>;
}

/**
 * Keeps saves and moves of the same files apart. A save asked for while its
 * file moves is written where the file ends up, and a move waits for the saves
 * already writing what it takes along.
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

    /** Runs `move`, which takes the file or folder `from` to `to`. */
    async move<T>(
        from: string,
        to: string,
        move: () => Promise<T>,
    ): Promise<T> {
        const writing = [...this.writes]
            .filter(([, file]) => this.remap(file, from, to) !== file)
            .map(([write]) => write);
        const moved = Promise.allSettled(writing).then(move);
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
        return [...this.moves].find(
            ({ from, to }) => this.remap(file, from, to) !== file,
        );
    }
}
