import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    createRunActivityStore,
    RUN_ACTIVITY_MIN_VISIBLE_MS,
    RUN_ACTIVITY_SHOW_AFTER_MS,
} from '../runActivity';

describe('run activity indicator', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it('shows nothing for a run that settles under the threshold', () => {
        const store = createRunActivityStore();
        const listener = vi.fn();
        store.subscribe(listener);
        const token = store.begin();
        store.report({ kind: 'compiling' });
        vi.advanceTimersByTime(RUN_ACTIVITY_SHOW_AFTER_MS - 1);
        store.end(token);
        vi.advanceTimersByTime(1000);
        expect(store.getSnapshot().visible).toBe(false);
    });

    it('shows a run busy past the threshold, with its latest stage', () => {
        const store = createRunActivityStore();
        store.begin();
        store.report({ done: 1, kind: 'loadingSamples', total: 5 });
        vi.advanceTimersByTime(RUN_ACTIVITY_SHOW_AFTER_MS);
        expect(store.getSnapshot()).toEqual({
            activity: { done: 1, kind: 'loadingSamples', total: 5 },
            visible: true,
        });
        store.report({ done: 3, kind: 'loadingSamples', total: 5 });
        expect(store.getSnapshot().activity).toEqual({
            done: 3,
            kind: 'loadingSamples',
            total: 5,
        });
    });

    it('stays visible for the minimum time once shown', () => {
        const store = createRunActivityStore();
        const token = store.begin();
        vi.advanceTimersByTime(RUN_ACTIVITY_SHOW_AFTER_MS + 10);
        store.end(token);
        expect(store.getSnapshot().visible).toBe(true);
        vi.advanceTimersByTime(RUN_ACTIVITY_MIN_VISIBLE_MS - 11);
        expect(store.getSnapshot().visible).toBe(true);
        vi.advanceTimersByTime(1);
        expect(store.getSnapshot().visible).toBe(false);
    });

    it('hides at once when the run ends after the minimum time', () => {
        const store = createRunActivityStore();
        const token = store.begin();
        vi.advanceTimersByTime(
            RUN_ACTIVITY_SHOW_AFTER_MS + RUN_ACTIVITY_MIN_VISIBLE_MS,
        );
        store.end(token);
        expect(store.getSnapshot()).toEqual({ activity: null, visible: false });
    });

    it('ignores the end of a superseded run and keeps the newer one', () => {
        const store = createRunActivityStore();
        const first = store.begin();
        vi.advanceTimersByTime(200);
        const second = store.begin();
        store.end(first);
        vi.advanceTimersByTime(RUN_ACTIVITY_SHOW_AFTER_MS - 200);
        expect(store.getSnapshot().visible).toBe(true);
        store.end(second);
        vi.advanceTimersByTime(RUN_ACTIVITY_MIN_VISIBLE_MS);
        expect(store.getSnapshot().visible).toBe(false);
    });

    it('a cancelled run before the threshold never shows', () => {
        const store = createRunActivityStore();
        const token = store.begin();
        vi.advanceTimersByTime(100);
        store.end(token);
        vi.advanceTimersByTime(RUN_ACTIVITY_SHOW_AFTER_MS * 2);
        expect(store.getSnapshot().visible).toBe(false);
    });

    it('a run started while the last one lingers keeps it on screen', () => {
        const store = createRunActivityStore();
        const first = store.begin();
        vi.advanceTimersByTime(RUN_ACTIVITY_SHOW_AFTER_MS);
        store.end(first);
        store.begin();
        vi.advanceTimersByTime(RUN_ACTIVITY_MIN_VISIBLE_MS * 4);
        expect(store.getSnapshot().visible).toBe(true);
    });

    it('waiting for a bar is not busy', () => {
        const store = createRunActivityStore();
        store.begin();
        vi.advanceTimersByTime(100);
        store.report({ kind: 'waitingForBar' });
        vi.advanceTimersByTime(RUN_ACTIVITY_SHOW_AFTER_MS * 2);
        expect(store.getSnapshot().visible).toBe(false);
    });

    it('ignores stages reported while no run is busy', () => {
        const store = createRunActivityStore();
        store.report({ kind: 'compiling' });
        expect(store.getSnapshot()).toEqual({ activity: null, visible: false });
    });
});
