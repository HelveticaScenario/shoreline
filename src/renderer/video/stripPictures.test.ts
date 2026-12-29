import { expect, it, vi } from 'vitest';
import { stripPictures } from './stripPictures';

const cellAt = (x: number) => ({ height: 126, width: 224, x, y: 0 });
const image = {} as CanvasImageSource;

it('hands each track its cell, and asks only for tracks someone shows', () => {
    const first = vi.fn();
    const second = vi.fn();
    const stopFirst = stripPictures.subscribe('a', first);
    const stopSecond = stripPictures.subscribe('b', second);
    expect([...stripPictures.keys]).toEqual(['a', 'b']);
    const cells = new Map([
        ['a', cellAt(0)],
        ['b', cellAt(224)],
        ['gone', cellAt(448)],
    ]);
    stripPictures.publish(image, cells);
    expect(first).toHaveBeenCalledExactlyOnceWith(image, cellAt(0));
    expect(second).toHaveBeenCalledExactlyOnceWith(image, cellAt(224));

    stopFirst();
    expect([...stripPictures.keys]).toEqual(['b']);
    stopSecond();
    expect([...stripPictures.keys]).toEqual([]);
});

it('awaits a picture from when a strip shows to the next one', () => {
    expect(stripPictures.awaited).toBe(false);
    const stop = stripPictures.subscribe('a', () => undefined);
    expect(stripPictures.awaited).toBe(true);
    stripPictures.publish(image, new Map([['a', cellAt(0)]]));
    expect(stripPictures.awaited).toBe(false);
    stop();
    stripPictures.subscribe('b', () => undefined)();
    expect(stripPictures.awaited).toBe(false);
});
