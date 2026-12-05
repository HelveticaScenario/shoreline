import { vi } from 'vitest';

/** Stands animation frames in for a test: `next` runs the waiting ones. */
export function stubFrames() {
    const waiting = new Map<number, () => void>();
    let last = 0;
    vi.stubGlobal('requestAnimationFrame', (run: () => void) => {
        waiting.set(++last, run);
        return last;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => waiting.delete(id));
    return {
        next: () => {
            const runs = [...waiting.values()];
            waiting.clear();
            runs.forEach((run) => run());
        },
    };
}
