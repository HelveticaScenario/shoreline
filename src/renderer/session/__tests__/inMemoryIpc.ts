/** Stand-ins for the two directions of Electron IPC between a renderer and main. */

/**
 * Delivers calls in order, each in a macrotask of its own, as one IPC
 * direction does. React settles between two of them.
 */
export class MessageQueue {
    private readonly queue: Array<() => void> = [];
    private scheduled = false;

    post(fn: () => void): void {
        this.queue.push(fn);
        this.schedule();
    }

    private schedule(): void {
        if (this.scheduled || this.queue.length === 0) {
            return;
        }
        this.scheduled = true;
        setImmediate(() => {
            this.queue.shift()!();
            this.scheduled = false;
            this.schedule();
        });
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
