// @vitest-environment jsdom

import { act, createElement } from 'react';
import { beforeEach, expect, test, vi } from 'vitest';
import { mount } from '../../../__tests__/mount';

const { showing } = vi.hoisted(() => ({
    showing: { current: null as string | null },
}));
vi.mock('../usePatchRunner', () => ({
    editorShowing: (bufferId: string) =>
        showing.current === bufferId ? {} : null,
}));

import { saveRunBuffers } from '../../runBuffers';
import { usePatchPickup } from '../usePatchPickup';

const SONG = { bufferId: '/ws/song.sl', sourceId: 'song' };

const openBuffer = vi.fn();
const pickUp = vi.fn();
let modelChanged: () => void = () => {};
const editorInstance = {
    onDidChangeModel: (listener: () => void) => {
        modelChanged = listener;
        return { dispose: () => {} };
    },
} as never;

function Pickup({ active, isReady }: { active?: string; isReady: boolean }) {
    usePatchPickup({
        activeBufferId: active,
        editorInstance,
        isReady,
        openBuffer,
        pickUp,
    });
    return null;
}
const render = async (props: Parameters<typeof Pickup>[0]) => {
    mount(createElement(Pickup, props));
    await act(async () => {});
};

beforeEach(() => {
    vi.clearAllMocks();
    window.sessionStorage.clear();
    openBuffer.mockResolvedValue(undefined);
    pickUp.mockResolvedValue(undefined);
    showing.current = null;
});

test('a window that has run nothing picks nothing up', async () => {
    await render({ isReady: true });
    expect(openBuffer).not.toHaveBeenCalled();
    expect(pickUp).not.toHaveBeenCalled();
});

test("the patch is picked up once its buffer's text is in the editor", async () => {
    saveRunBuffers([SONG]);
    await render({ isReady: false });
    expect(openBuffer).not.toHaveBeenCalled();
    openBuffer.mockImplementation(async () => {});
    mount(createElement(Pickup, { active: SONG.bufferId, isReady: true }));
    await act(async () => {});
    expect(openBuffer).toHaveBeenCalledExactlyOnceWith(SONG);
    expect(pickUp).not.toHaveBeenCalled();
    showing.current = SONG.bufferId;
    await act(async () => modelChanged());
    expect(pickUp).toHaveBeenCalledExactlyOnceWith([SONG]);
});

test('a patch whose file is gone is picked up without an editor', async () => {
    saveRunBuffers([SONG]);
    openBuffer.mockRejectedValue(new Error('No such file'));
    await render({ isReady: true });
    expect(pickUp).toHaveBeenCalledExactlyOnceWith([SONG]);
});
