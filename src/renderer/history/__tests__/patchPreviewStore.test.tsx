// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { HistoryRow } from '../../../shared/historyTypes';
import type { SongCuePreview } from '../../../shared/song/songIpc';
import { mount } from '../../__tests__/mount';

const api = vi.hoisted(() => ({
    history: { source: vi.fn() },
    song: { preview: vi.fn() },
}));
vi.mock('../../electronAPI', () => ({ default: api }));

import {
    closePatchPreview,
    openCuePreview,
    openHistoryPreview,
    refreshCuePreview,
    usePatchPreview,
} from '../patchPreviewStore';

const ROW = { id: 'n' } as HistoryRow;
const CUE: SongCuePreview = {
    against: 'plays\n',
    failures: [{ error: 'no scene', ref: 'drop' }],
    text: 'composed\n',
};
const returnTo = { focus: vi.fn() };
const cue = (line = 3) => ({
    filePath: '/ws/live.sl',
    label: 'drop',
    line,
    ref: 'drop',
    returnTo,
    script: "cue('drop')\n",
});

/** Resolves when the test says, so opens can finish out of order. */
function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((r) => (resolve = r));
    return { promise, resolve };
}

function shown() {
    const seen: { current: ReturnType<typeof usePatchPreview> } = {
        current: null,
    };
    function Probe() {
        seen.current = usePatchPreview();
        return null;
    }
    mount(<Probe />);
    return seen;
}

afterEach(() => {
    act(closePatchPreview);
    vi.clearAllMocks();
});

describe('patchPreviewStore', () => {
    test('shows a node, then a cue in its place', async () => {
        const seen = shown();
        api.history.source.mockResolvedValue('node\n');
        await act(() => openHistoryPreview('/ws/live.sl', ROW, true));
        expect(seen.current).toEqual({
            filePath: '/ws/live.sl',
            guest: true,
            kind: 'node',
            row: ROW,
            text: 'node\n',
        });
        api.song.preview.mockResolvedValue(CUE);
        await act(() => openCuePreview(cue()));
        expect(api.song.preview).toHaveBeenCalledWith(
            '/ws/live.sl',
            'drop',
            "cue('drop')\n",
        );
        expect(seen.current).toEqual({ ...CUE, ...cue(), kind: 'cue' });
    });

    test('only the newest open shows, whichever answers first', async () => {
        const seen = shown();
        const node = deferred<string>();
        api.history.source.mockReturnValue(node.promise);
        const first = openHistoryPreview('/ws/live.sl', ROW, false);
        api.song.preview.mockResolvedValue(CUE);
        await act(() => openCuePreview(cue(7)));
        node.resolve('node\n');
        await act(() => first);
        expect(seen.current).toMatchObject({ kind: 'cue', line: 7 });
    });

    test('closing drops an open still loading', async () => {
        const seen = shown();
        const composed = deferred<SongCuePreview>();
        api.song.preview.mockReturnValue(composed.promise);
        const opening = openCuePreview(cue());
        act(closePatchPreview);
        composed.resolve(CUE);
        await act(() => opening);
        expect(seen.current).toBeNull();
    });

    test('a refresh shows the cue composed again, keeps one that comes out the same, and leaves a node alone', async () => {
        const seen = shown();
        api.song.preview.mockResolvedValue(CUE);
        await act(() => openCuePreview(cue()));
        const opened = seen.current;
        await act(() => refreshCuePreview());
        expect(seen.current).toBe(opened);
        api.song.preview.mockResolvedValue({ ...CUE, against: 'moved on\n' });
        await act(() => refreshCuePreview());
        expect(seen.current).toEqual({
            ...CUE,
            ...cue(),
            against: 'moved on\n',
            kind: 'cue',
        });
        api.history.source.mockResolvedValue('node\n');
        await act(() => openHistoryPreview('/ws/live.sl', ROW, false));
        api.song.preview.mockClear();
        await act(() => refreshCuePreview());
        expect(api.song.preview).not.toHaveBeenCalled();
        expect(seen.current).toMatchObject({ kind: 'node' });
    });

    test('a refresh answered after a newer open shows nothing of it', async () => {
        const seen = shown();
        api.song.preview.mockResolvedValue(CUE);
        await act(() => openCuePreview(cue()));
        const composed = deferred<SongCuePreview>();
        api.song.preview.mockReturnValue(composed.promise);
        const refreshing = refreshCuePreview();
        api.song.preview.mockResolvedValue(CUE);
        await act(() => openCuePreview(cue(9)));
        composed.resolve({ ...CUE, text: 'stale\n' });
        await act(() => refreshing);
        expect(seen.current).toMatchObject({ line: 9, text: 'composed\n' });
    });

    test('a node with no text shows nothing', async () => {
        const seen = shown();
        api.history.source.mockResolvedValue(null);
        await act(() => openHistoryPreview('/ws/live.sl', ROW, false));
        expect(seen.current).toBeNull();
    });
});
