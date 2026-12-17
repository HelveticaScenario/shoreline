import {
    formatElapsedTime,
    type RecordingMode,
} from '../app/hooks/useRecording';

interface AudioControlsProps {
    isRunning: boolean;
    recordingMode: RecordingMode | null;
    recordingElapsedSeconds: number;
    isRecordingBusy: boolean;
    onStop: () => void;
    onStartAudioRecording: () => void;
    onStartVideoRecording: () => void;
    onStopRecording: () => void;
    onUpdatePatch: () => void;
}

export function AudioControls({
    isRunning,
    recordingMode,
    recordingElapsedSeconds,
    isRecordingBusy,
    onStop,
    onStartAudioRecording,
    onStartVideoRecording,
    onStopRecording,
    onUpdatePatch,
}: AudioControlsProps) {
    const modeLabel = recordingMode === 'video' ? 'Video' : 'Audio';

    return (
        <div className="audio-controls">
            <div className="control-buttons">
                <button
                    onClick={onUpdatePatch}
                    className="btn btn-primary"
                    title="Ctrl+Enter"
                >
                    ▶ Update Patch
                </button>

                <button
                    onClick={onStop}
                    disabled={!isRunning}
                    className="btn btn-danger"
                    title="Ctrl+."
                >
                    ⏹ Stop
                </button>

                <span className="control-divider" aria-hidden="true" />

                {recordingMode !== null ? (
                    <button
                        onClick={onStopRecording}
                        disabled={isRecordingBusy}
                        className="btn btn-danger recording"
                        title={`Stop ${modeLabel} Recording`}
                    >
                        {isRecordingBusy
                            ? 'Saving…'
                            : `⏹ Stop ${modeLabel} ${formatElapsedTime(recordingElapsedSeconds)}`}
                    </button>
                ) : (
                    <>
                        <button
                            onClick={onStartAudioRecording}
                            disabled={isRecordingBusy}
                            className="btn btn-secondary"
                            title="Record primary stereo audio (24-bit WAV)"
                        >
                            ⏺ Audio
                        </button>
                        <button
                            onClick={onStartVideoRecording}
                            disabled={isRecordingBusy}
                            className="btn btn-secondary"
                            title="Record Performance window with stereo audio"
                        >
                            ⏺ Video
                        </button>
                    </>
                )}
            </div>
        </div>
    );
}
