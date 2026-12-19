import { beforeEach, describe, expect, it, vi } from 'vitest';

const { bridge, controlDrag, editorBinding } = vi.hoisted(() => ({
    bridge: {
        clearLocalControlsDiverged: vi.fn(),
        isInMultiplayerSession: vi.fn(() => true),
        markLocalControlsDiverged: vi.fn(),
        sendSessionLiveControl: vi.fn(),
    },
    controlDrag: {
        finishSessionControlDrag: vi.fn(),
        setSessionControlLock: vi.fn(),
    },
    editorBinding: {
        applySessionCodePreview: vi.fn(() => true),
        getSessionModelText: vi.fn(() => null),
        resyncSessionModel: vi.fn(),
        syncLocalPreviewToYjs: vi.fn(() => true),
    },
}));
vi.mock('../../session/sessionBridge', () => bridge);
vi.mock('../../session/sessionControlDrag', () => controlDrag);
vi.mock('../../session/sessionEditorBinding', () => editorBinding);

import type { MixerControlAction } from '../../../shared/sessionTypes';
import { MixerSessionDrags } from '../mixerSessionDrags';

const gain = (value: number) => ({
    makeEdit: () => null,
    semanticAction: { type: 'gain', value } as MixerControlAction,
    text: String(value),
});

const liveSends = () =>
    bridge.sendSessionLiveControl.mock.calls.map(([event]) => [
        event.action.value,
        event.live,
    ]);

function drags() {
    return new MixerSessionDrags({
        dropTrack: vi.fn(),
        mainOf: () => false,
        preview: () => true,
        syncIntent: vi.fn(),
    });
}

beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
});

describe('a session mixer drag flushed by a run', () => {
    it('sends its latest value, ends the live stream and keeps the lock', () => {
        const mixer = drags();
        mixer.drag('main.sl', 'bass', 'gain', gain(4), true);
        mixer.drag('main.sl', 'bass', 'gain', gain(3.5), true);
        expect(liveSends()).toEqual([[4, true]]);

        mixer.commitAll();
        expect(liveSends()).toEqual([
            [4, true],
            [3.5, true],
            [3.5, false],
        ]);
        expect(editorBinding.syncLocalPreviewToYjs).toHaveBeenCalledWith(
            'main.sl',
        );
        expect(controlDrag.setSessionControlLock.mock.calls).toEqual([
            ['main.sl', 'mixer:bass:gain', true],
        ]);
        vi.runAllTimers();
        expect(liveSends()).toHaveLength(3);

        mixer.release('main.sl', 'bass', 'gain', gain(3), true);
        expect(controlDrag.finishSessionControlDrag).toHaveBeenCalledOnce();
        expect(controlDrag.setSessionControlLock).toHaveBeenLastCalledWith(
            'main.sl',
            'mixer:bass:gain',
            false,
        );
    });
});
