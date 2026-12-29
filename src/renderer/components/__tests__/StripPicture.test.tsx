// @vitest-environment jsdom

import { act, createElement } from 'react';
import { expect, test, vi } from 'vitest';
import { mount, unmount } from '../../__tests__/mount';
import { stripPictures } from '../../video/stripPictures';
import { StripPicture } from '../StripPicture';
import { setOnScreen } from './onScreen';

test('asks for pictures only while it is on screen, and copies its own', () => {
    const drawImage = vi.fn();
    HTMLCanvasElement.prototype.getContext = (() => ({
        drawImage,
    })) as never;
    const canvas = mount(
        createElement(StripPicture, { trackKey: 'back' }),
    ).querySelector('canvas')!;
    expect([...stripPictures.keys]).toEqual([]);

    act(() => setOnScreen(canvas, true));
    expect([...stripPictures.keys]).toEqual(['back']);
    const image = document.createElement('canvas');
    const cell = (x: number) => ({ height: 126, width: 224, x, y: 126 });
    stripPictures.publish(
        image,
        new Map([
            ['other', cell(0)],
            ['back', cell(224)],
        ]),
    );
    expect(drawImage.mock.calls).toEqual([
        [image, 224, 126, 224, 126, 0, 0, 224, 126],
    ]);

    act(() => setOnScreen(canvas, false));
    expect([...stripPictures.keys]).toEqual([]);
    act(() => setOnScreen(canvas, true));
    expect([...stripPictures.keys]).toEqual(['back']);
    unmount();
    expect([...stripPictures.keys]).toEqual([]);
});
