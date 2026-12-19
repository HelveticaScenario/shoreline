import * as fs from 'node:fs';
import { songPathFor } from '../../shared/song/songPaths';

/**
 * Moves the song script of the patch that `move` just moved from `from` to
 * `to` along with it, unless the patch has none or a file already holds
 * the script's new place.
 */
export function moveSongWith(
    from: string,
    to: string,
    move: (from: string, to: string) => void,
): void {
    const oldSong = songPathFor(from);
    const newSong = songPathFor(to);
    if (
        oldSong === null ||
        newSong === null ||
        oldSong === newSong ||
        !fs.existsSync(oldSong) ||
        fs.existsSync(newSong)
    ) {
        return;
    }
    try {
        move(oldSong, newSong);
    } catch (error) {
        console.error('The song script stayed behind its patch:', error);
    }
}
