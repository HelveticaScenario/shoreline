import { expect, it, vi } from 'vitest';
import { FrameFeed } from './frameFeed';

it('gives each value to everyone who listens, and is wanted while anyone does', () => {
    const feed = new FrameFeed<number>();
    const [first, second] = [vi.fn(), vi.fn()];
    expect(feed.wanted).toBe(false);
    feed.publish(1);
    const stopFirst = feed.subscribe(first);
    const stopSecond = feed.subscribe(second);
    feed.publish(2);
    stopFirst();
    expect(feed.wanted).toBe(true);
    feed.publish(3);
    stopSecond();
    expect(feed.wanted).toBe(false);
    expect(first.mock.calls).toEqual([[2]]);
    expect(second.mock.calls).toEqual([[2], [3]]);
});

it('is awaited from when someone starts to listen until the next value', () => {
    const feed = new FrameFeed<number>();
    feed.subscribe(vi.fn())();
    expect(feed.awaited).toBe(false);
    feed.subscribe(vi.fn());
    expect(feed.awaited).toBe(true);
    feed.publish(1);
    expect(feed.awaited).toBe(false);
    feed.subscribe(vi.fn());
    expect(feed.awaited).toBe(true);
});
