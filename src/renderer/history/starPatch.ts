import type { StarResult } from '../../shared/historyTypes';
import { isPatchPath } from '../../shared/patchFiles';
import { isUntitledId } from '../app/buffers';
import electronAPI from '../electronAPI';
import { showStarNotice } from './starNoticeStore';

/** What to tell the user of a star; null after a save that did just what it says. */
function starMessage(
    { star, unplayed }: StarResult,
    saved: boolean,
): string | null {
    switch (star) {
        case 'waiting':
            return unplayed
                ? "The waiting update gets its star when it plays; your newer edits aren't in it"
                : 'Starred once it plays';
        case 'none':
            return saved ? null : "Nothing to star: this patch hasn't played";
        case 'set':
            return unplayed
                ? "Starred the last update; your newer edits haven't been played"
                : saved
                  ? null
                  : 'Starred';
    }
}

/**
 * Stars what the patch of buffer `bufferId` plays in its history. The buffer
 * holds `code`; `saved` when a save stars it.
 */
export async function starPatch(
    bufferId: string,
    code: string,
    saved = false,
): Promise<void> {
    if (!isUntitledId(bufferId) && !isPatchPath(bufferId)) {
        return;
    }
    try {
        const message = starMessage(
            await electronAPI.history.star(bufferId, code),
            saved,
        );
        if (message !== null) {
            showStarNotice(message);
        }
    } catch (error) {
        console.error('Failed to star the patch:', error);
        showStarNotice("Couldn't add a star to this patch's history");
    }
}
