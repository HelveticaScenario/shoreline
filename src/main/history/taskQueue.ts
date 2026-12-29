/** Runs tasks one at a time, in the order they are given. */
export class TaskQueue {
    private last: Promise<unknown> = Promise.resolve();

    /** Runs `task` once every earlier one is done or has failed. */
    run<T>(task: () => T | Promise<T>): Promise<T> {
        const result = this.last.then(task);
        this.last = result.catch(() => {});
        return result;
    }
}
