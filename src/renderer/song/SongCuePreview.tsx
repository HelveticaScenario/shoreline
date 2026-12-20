import { useEffect } from 'react';
import type { editor } from 'monaco-editor';
import {
    closePatchPreview,
    refreshCuePreview,
    usePatchPreview,
} from '../history/patchPreviewStore';
import {
    ReadOnlyDiffOverlay,
    ReadOnlyHint,
    useShownModel,
} from '../history/ReadOnlyDiffOverlay';
import { useCustomMonaco } from '../hooks/useCustomMonaco';
import { useSongState } from './useSongState';
import './song.css';

/**
 * The patch a song script's cue would play, read-only over the patch
 * editor, its differences from what plays marked, under a banner naming the
 * cue and the slots that would hold what plays. Nothing sounds or changes;
 * as the song moves on to another cue, it is composed again over that.
 */
export function SongCuePreview({
    liveEditor,
}: {
    liveEditor: editor.IStandaloneCodeEditor | null;
}) {
    const song = useSongState();
    const playing = `${song.runId}\0${song.cue?.line}\0${song.cue?.at}\0${song.cue?.launch}`;
    useEffect(() => {
        refreshCuePreview().catch((error: unknown) => {
            console.error('Failed to preview the cue:', error);
        });
    }, [playing]);
    const shown = usePatchPreview();
    const preview = shown?.kind === 'cue' ? shown : null;
    const monaco = useCustomMonaco();
    const liveModel = useShownModel(
        liveEditor,
        monaco,
        preview?.filePath ?? null,
    );
    if (!preview || !monaco || !liveModel) {
        return null;
    }
    const close = () => {
        closePatchPreview();
        preview.returnTo.focus();
    };
    return (
        <ReadOnlyDiffOverlay
            key={`${preview.filePath}\0${preview.line}`}
            label="Cue preview"
            monaco={monaco}
            liveModel={liveModel}
            text={preview.text}
            against={preview.against}
            onClose={close}
            banner={
                <>
                    <div className="patch-preview-title">
                        <span className="patch-preview-kind">
                            Cue {preview.label}
                        </span>
                        <span>line {preview.line}</span>
                        <ReadOnlyHint />
                    </div>
                    {preview.failures.length > 0 && (
                        <ul
                            className="song-preview-failures"
                            aria-label="Slots that would hold"
                        >
                            {preview.failures.map(({ error, ref }) => (
                                <li key={`${ref}\0${error}`}>
                                    {ref}: {error}
                                </li>
                            ))}
                        </ul>
                    )}
                </>
            }
        />
    );
}
