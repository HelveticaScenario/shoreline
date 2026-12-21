import type { HistoryFold } from './historyFold';
import type { HistoryRecord, SaveRecord, UpdateRecord } from './historyRecords';

/** An update or save new ones follow. */
export interface HeadNode {
    id: string;
    src: string;
    ts: number;
}

/** The update the next update follows, and the save the next save does. */
export interface Heads {
    updateHead: HeadNode | null;
    saveHead: HeadNode | null;
}

export const headOf = ({ id, src, ts }: HeadNode): HeadNode => ({
    id,
    src,
    ts,
});

/** The one of `tips`, oldest first, holding `text`, else the newest. */
function pickHead(
    tips: readonly (UpdateRecord | SaveRecord)[],
    text: string | null,
): HeadNode | null {
    const tip = tips.find(({ src }) => src === text) ?? tips.at(-1);
    return tip ? headOf(tip) : null;
}

/** Where a history read from disk continues, given its file's text. */
export const headsOf = (fold: HistoryFold, diskText: string | null): Heads => ({
    saveHead: pickHead(fold.saveTips, diskText),
    updateHead: pickHead(fold.updateTips, diskText),
});

/**
 * `heads` once another writer added `arrived` to the history: the newest of
 * its tips when the file's text came with them, as a git pull brings both.
 * Otherwise the file still holds what `heads` do, and they stay.
 */
export function headsAfter(
    heads: Heads,
    fold: HistoryFold,
    arrived: readonly HistoryRecord[],
    diskText: string | null,
): Heads {
    if (!arrived.some((r) => 'src' in r && r.src === diskText)) {
        return heads;
    }
    const ids = new Set(arrived.map(({ id }) => id));
    const isNew = ({ id }: { id: string }) => ids.has(id);
    return {
        saveHead:
            pickHead(fold.saveTips.filter(isNew), diskText) ?? heads.saveHead,
        updateHead:
            pickHead(fold.updateTips.filter(isNew), diskText) ??
            heads.updateHead,
    };
}
