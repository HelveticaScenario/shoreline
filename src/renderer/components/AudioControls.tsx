import { Button } from './ui';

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
                <Button
                    variant="primary-soft"
                    size="sm"
                    onClick={onUpdatePatch}
                    disabled={isSyncingAssets}
                    title="Ctrl+Enter"
                >
                    ▶ Update Patch
                </Button>

                <Button
                    variant="danger"
                    size="sm"
                    onClick={onStop}
                    disabled={!isRunning && !isSyncingAssets}
                    title="Ctrl+."
                >
                    ⏹ Stop
                </Button>
            </div>
        </div>
    );
}
