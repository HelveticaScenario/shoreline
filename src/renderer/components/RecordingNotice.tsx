import { useEffect, useEffectEvent } from 'react';
import electronAPI from '../electronAPI';
import './AudioDeviceBanner.css';

export interface SavedRecordingNotice {
    path: string;
    mode: 'audio' | 'video';
    droppedFrames: number;
}

const NOTICE_MS = 10_000;

function basename(filePath: string): string {
    return filePath.split(/[/\\]/).at(-1) ?? filePath;
}

/** Brief status banner confirming a finished audio or video recording. */
export function RecordingNotice({
    notice,
    onDismiss,
}: {
    notice: SavedRecordingNotice | null;
    onDismiss: () => void;
}) {
    const dismiss = useEffectEvent(onDismiss);

    useEffect(() => {
        if (!notice || notice.droppedFrames > 0) return;
        const timer = setTimeout(() => dismiss(), NOTICE_MS);
        return () => clearTimeout(timer);
    }, [notice]);

    if (!notice) return null;

    const kind = notice.mode === 'video' ? 'Video' : 'Audio';
    const droppedNote =
        notice.droppedFrames > 0
            ? ` (${notice.droppedFrames} audio frames dropped)`
            : '';

    return (
        <div
            className={`audio-device-banner${notice.droppedFrames > 0 ? ' audio-device-banner--stopped' : ''}`}
            role="status"
        >
            <span className="audio-device-banner__message" title={notice.path}>
                {kind} recording saved to {basename(notice.path)}
                {droppedNote}
            </span>
            <button
                type="button"
                className="audio-device-banner__dismiss"
                onClick={() =>
                    void electronAPI.shell.showItemInFolder(notice.path)
                }
            >
                Show in Folder
            </button>
            <button
                type="button"
                className="audio-device-banner__dismiss"
                onClick={onDismiss}
            >
                Dismiss
            </button>
        </div>
    );
}
