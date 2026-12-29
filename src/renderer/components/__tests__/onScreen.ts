/** Stands in for the browser's IntersectionObserver, which jsdom lacks. Nothing
 *  is on screen until a test says so. */
let report: IntersectionObserverCallback;

Object.assign(globalThis, {
    IntersectionObserver: class {
        constructor(callback: IntersectionObserverCallback) {
            report = callback;
        }
        observe() {}
        unobserve() {}
        disconnect() {}
    },
});

/** Brings `target` on screen, or takes it off. */
export function setOnScreen(target: Element, isIntersecting: boolean): void {
    report(
        [{ isIntersecting, target } as unknown as IntersectionObserverEntry],
        null as unknown as IntersectionObserver,
    );
}
