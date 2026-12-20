import { songPathFor } from '../../shared/song/songPaths';
import type { SongControl } from '../../shared/song/songTypes';
import { normalizeRelativePath } from './hostWorkspaceFs';
import type { WorkspaceDocStore } from './workspaceDoc';

/**
 * `control` as a guest sends it: Play and Run from Cursor carry the state
 * vector of the song script as this guest's doc holds it, so the host plays
 * it only once it holds this guest's edits too.
 */
export function guestSongControl(
    docs: Pick<WorkspaceDocStore, 'stateVector'>,
    control: SongControl,
): SongControl {
    if (control.action !== 'run' && control.action !== 'seek') {
        return control;
    }
    const songPath = songPathFor(normalizeRelativePath(control.path));
    const seen = songPath === null ? null : docs.stateVector(songPath);
    return seen === null ? control : { ...control, seen };
}
