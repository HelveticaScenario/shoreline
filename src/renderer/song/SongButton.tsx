import { Music } from 'lucide-react';
import type { SongTarget } from './songCommands';
import { setSongPaneOpen, useSongPaneOpen } from './songPaneStore';

/**
 * Opens or closes the song pane of `target`'s patch, or says why it has no
 * song: an untitled buffer has none until it is saved.
 */
export function SongButton({
    target,
    className,
}: {
    target: SongTarget;
    className: string;
}) {
    const open = useSongPaneOpen(target.patchPath);
    const { patchPath } = target;
    return (
        <button
            className={className}
            disabled={patchPath === null}
            aria-pressed={open}
            title={
                patchPath === null
                    ? target.reason
                    : open
                      ? 'Close the song script'
                      : 'Open the song script beside the patch'
            }
            onClick={() => {
                if (patchPath !== null) {
                    setSongPaneOpen(patchPath, !open);
                }
            }}
        >
            <Music size={12} />
            Song
        </button>
    );
}
