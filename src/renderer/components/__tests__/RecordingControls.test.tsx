// @vitest-environment jsdom

import { act, createElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mount } from '../../__tests__/mount';

const chooseDirectory = vi.fn<() => Promise<string | null>>();
const openPath = vi.fn<(p: string) => Promise<string>>();

vi.mock('../../electronAPI', () => ({
    default: {
        recording: {
            chooseDirectory: () => chooseDirectory(),
        },
        shell: {
            openPath: (p: string) => openPath(p),
        },
    },
}));

import { formatElapsedTime } from '../../app/hooks/useRecording';
import { AudioControls } from '../AudioControls';
import { RecordingSettingsTab } from '../RecordingSettingsTab';

beforeEach(() => {
    chooseDirectory.mockReset();
    openPath.mockReset();
});

describe('formatElapsedTime', () => {
    it('formats seconds as MM:SS and H:MM:SS', () => {
        expect(formatElapsedTime(0)).toBe('00:00');
        expect(formatElapsedTime(9)).toBe('00:09');
        expect(formatElapsedTime(75)).toBe('01:15');
        expect(formatElapsedTime(3661)).toBe('1:01:01');
    });
});

describe('AudioControls recording UI', () => {
    it('shows Audio and Video record buttons when idle', () => {
        const onStartAudioRecording = vi.fn();
        const onStartVideoRecording = vi.fn();
        const container = mount(
            createElement(AudioControls, {
                isRecordingBusy: false,
                isRunning: true,
                onStartAudioRecording,
                onStartVideoRecording,
                onStop: vi.fn(),
                onStopRecording: vi.fn(),
                onUpdatePatch: vi.fn(),
                recordingElapsedSeconds: 0,
                recordingMode: null,
            }),
        );

        const buttons = [...container.querySelectorAll('button')];
        const audioBtn = buttons.find((b) => b.textContent?.includes('Audio'));
        const videoBtn = buttons.find((b) => b.textContent?.includes('Video'));
        expect(audioBtn).toBeTruthy();
        expect(videoBtn).toBeTruthy();

        act(() => audioBtn!.click());
        act(() => videoBtn!.click());
        expect(onStartAudioRecording).toHaveBeenCalledTimes(1);
        expect(onStartVideoRecording).toHaveBeenCalledTimes(1);
    });

    it('shows pulsing Stop button with elapsed timer while recording', () => {
        const onStopRecording = vi.fn();
        const container = mount(
            createElement(AudioControls, {
                isRecordingBusy: false,
                isRunning: true,
                onStartAudioRecording: vi.fn(),
                onStartVideoRecording: vi.fn(),
                onStop: vi.fn(),
                onStopRecording,
                onUpdatePatch: vi.fn(),
                recordingElapsedSeconds: 83,
                recordingMode: 'video',
            }),
        );

        const stopRecBtn = container.querySelector('button.recording');
        expect(stopRecBtn).toBeTruthy();
        expect(stopRecBtn!.textContent).toContain('Stop Video 01:23');

        act(() => (stopRecBtn as HTMLButtonElement).click());
        expect(onStopRecording).toHaveBeenCalledTimes(1);
    });
});

describe('RecordingSettingsTab', () => {
    it('shows unset placeholder and lets user choose a destination folder', async () => {
        chooseDirectory.mockResolvedValue('/Users/me/Recordings');
        const onConfigChange = vi.fn();
        const container = mount(
            createElement(RecordingSettingsTab, {
                config: {},
                onConfigChange,
            }),
        );

        expect(container.textContent).toContain('Not set');
        const chooseBtn = [...container.querySelectorAll('button')].find((b) =>
            b.textContent?.includes('Choose Folder'),
        );
        expect(chooseBtn).toBeTruthy();

        await act(async () => {
            chooseBtn!.click();
        });
        expect(chooseDirectory).toHaveBeenCalledTimes(1);
        expect(onConfigChange).toHaveBeenCalledWith({
            recordingDirectory: '/Users/me/Recordings',
        });
    });

    it('shows current directory with Open Folder and Clear buttons', () => {
        openPath.mockResolvedValue('');
        const onConfigChange = vi.fn();
        const container = mount(
            createElement(RecordingSettingsTab, {
                config: { recordingDirectory: '/tmp/takes' },
                onConfigChange,
            }),
        );

        expect(container.textContent).toContain('/tmp/takes');
        const buttons = [...container.querySelectorAll('button')];
        const openBtn = buttons.find((b) =>
            b.textContent?.includes('Open Folder'),
        );
        const clearBtn = buttons.find((b) => b.textContent?.includes('Clear'));

        act(() => openBtn!.click());
        expect(openPath).toHaveBeenCalledWith('/tmp/takes');

        act(() => clearBtn!.click());
        expect(onConfigChange).toHaveBeenCalledWith({
            recordingDirectory: undefined,
        });
    });
});
