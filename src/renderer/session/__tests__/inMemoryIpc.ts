/** Stand-ins for the two directions of Electron IPC between a renderer and main. */

/** Delivers calls in order, each in a later macrotask, as one IPC direction does. */
export class MessageQueue {
    private readonly queue: Array<() => void> = [];
    private scheduled = false;

    post(fn: () => void): void {
        this.queue.push(fn);
        if (!this.scheduled) {
            this.scheduled = true;
            setImmediate(() => {
                this.scheduled = false;
                for (const next of this.queue.splice(0)) {
                    next();
                }
            });
        }
    }
}

type Listener<T> = (payload: T) => void;

/** One subscribable renderer event, as `menuEventHandler` builds them. */
export class RendererEvent<T> {
    private readonly listeners = new Set<Listener<T>>();

    subscribe = (listener: Listener<T>): (() => void) => {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    };

    fire(payload: T): void {
        for (const listener of [...this.listeners]) {
            listener(structuredClone(payload));
        }
    }
}
