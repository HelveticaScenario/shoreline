/** Hands each value out to whoever listens, such as a frame as it is drawn. */
export class FrameFeed<T> {
    private readonly listeners = new Set<(value: T) => void>();
    private newcomer = false;

    /** Whether anything listens, so that nothing is made for no one. */
    get wanted(): boolean {
        return this.listeners.size > 0;
    }

    /** Whether someone who listens has had no value yet. */
    get awaited(): boolean {
        return this.wanted && this.newcomer;
    }

    readonly publish = (value: T): void => {
        this.newcomer = false;
        for (const listener of this.listeners) listener(value);
    };

    /** Calls `listener` with every value; returns a function that stops it. */
    readonly subscribe = (listener: (value: T) => void): (() => void) => {
        this.listeners.add(listener);
        this.newcomer = true;
        return () => {
            this.listeners.delete(listener);
        };
    };
}
