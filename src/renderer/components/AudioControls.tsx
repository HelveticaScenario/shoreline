import { RunActivityStatus } from './RunActivityStatus';

interface AudioControlsProps {
    isRunning: boolean;
    isSyncingAssets?: boolean;
    isRecording: boolean;
    onStop: () => void;
    onStartRecording: () => void;
    onStopRecording: () => void;
    onUpdatePatch: () => void;
}

export function AudioControls({
    isRunning,
    isSyncingAssets = false,
    isRecording: _isRecording,
    onStop,
    onStartRecording: _onStartRecording,
    onStopRecording: _onStopRecording,
    onUpdatePatch,
}: AudioControlsProps) {
    return (
        <div className="audio-controls">
            <div className="control-buttons">
                <button
                    onClick={onUpdatePatch}
                    disabled={isSyncingAssets}
                    className="btn btn-primary"
                    title="Ctrl+Enter"
                >
                    {isSyncingAssets ? 'Syncing…' : '▶ Update Patch'}
                </button>

                <button
                    onClick={onStop}
                    disabled={!isRunning && !isSyncingAssets}
                    className="btn btn-danger"
                    title="Ctrl+."
                >
                    ⏹ Stop
                </button>
                {/* 
                // Recording is currently disabled pending implementation of multi-track recording and UI for managing recordings
                {isRecording ? (
                    <button
                        onClick={onStopRecording}
                        className="btn btn-danger recording"
                    >
                        ⏺ Stop Recording
                    </button>
                ) : (
                    <button
                        onClick={onStartRecording}
                        className="btn btn-secondary"
                        title="Ctrl+R / Cmd+R"
                    >
                        ⏺ Record
                    </button>
                )} */}
            </div>
            <RunActivityStatus />
        </div>
    );
}
