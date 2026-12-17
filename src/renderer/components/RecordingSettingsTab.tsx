import type { AppConfig } from '../../shared/ipcTypes';
import electronAPI from '../electronAPI';

interface RecordingSettingsTabProps {
    config: AppConfig;
    onConfigChange: (partial: Partial<AppConfig>) => void;
}

/** Destination folder and format overview for audio and video recording. */
export function RecordingSettingsTab({
    config,
    onConfigChange,
}: RecordingSettingsTabProps) {
    const directory = config.recordingDirectory;

    const handleChoose = async () => {
        const chosen = await electronAPI.recording.chooseDirectory();
        if (chosen) {
            onConfigChange({ recordingDirectory: chosen });
        }
    };

    const handleOpen = () => {
        if (directory) {
            void electronAPI.shell.openPath(directory);
        }
    };

    const handleClear = () => {
        onConfigChange({ recordingDirectory: undefined });
    };

    return (
        <div className="settings-tab-content">
            <div className="settings-section">
                <h3>Recording Destination</h3>
                <div
                    className={`settings-path-box${directory ? '' : ' settings-path-box--empty'}`}
                    title={directory || undefined}
                >
                    {directory ||
                        'Not set — Shoreline will ask for a folder when you start recording.'}
                </div>
                <div className="settings-path-actions">
                    <button
                        type="button"
                        className="btn btn-primary"
                        onClick={() => void handleChoose()}
                    >
                        {directory ? 'Change Folder…' : 'Choose Folder…'}
                    </button>
                    {directory && (
                        <>
                            <button
                                type="button"
                                className="btn btn-secondary"
                                onClick={handleOpen}
                            >
                                Open Folder
                            </button>
                            <button
                                type="button"
                                className="btn btn-secondary"
                                onClick={handleClear}
                            >
                                Clear
                            </button>
                        </>
                    )}
                </div>
            </div>

            <div className="settings-section">
                <h3>Output Formats</h3>
                <p className="settings-description">
                    Audio recordings capture the primary stereo pair as 24-bit
                    PCM WAV at the audio engine&apos;s sample rate.
                </p>
                <p className="settings-description">
                    Video recordings capture the Performance window together
                    with the primary stereo audio as MP4 (H.264 + AAC), falling
                    back to WebM (VP9 + Opus) when H.264/AAC encoding is not
                    available.
                </p>
            </div>
        </div>
    );
}
