import { buildPatchDocumentTree, parseShoreline } from '@shoreline/lang';
import type { PlayedSubmission } from '../updateLedger';

/**
 * The text a history keeps for what plays: the buffer text of the run it
 * takes from while every slot of that text plays as written, so the node
 * keeps the buffer's layout and comments, else the played source. A run
 * that holds slots back reports its committed slots assembled, which is
 * the buffer text less everything between its slots.
 */
export function playedText(
    played: Pick<PlayedSubmission, 'snapshots' | 'source'>,
    bufferText: string | undefined,
): string {
    if (bufferText === undefined || bufferText === played.source) {
        return played.source;
    }
    const { slots } = buildPatchDocumentTree(
        parseShoreline(bufferText, { cache: false, recover: true }),
    );
    const asWritten =
        slots.length === played.snapshots.size &&
        slots.every(
            (slot) =>
                played.snapshots.get(slot.id)?.sourceText === slot.sourceText,
        );
    return asWritten ? bufferText : played.source;
}
