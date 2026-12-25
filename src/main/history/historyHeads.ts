import type { HistoryFold } from './historyFold';
import type { HistoryRecord, UpdateRecord } from './historyRecords';

/** An update the next one may follow. */
export interface HeadNode {
    id: string;
    src: string;
    ts: number;
}

export const headOf = ({ id, src, ts }: HeadNode): HeadNode => ({
    id,
    src,
    ts,
});

/** The one of `tips`, oldest first, holding `text`, else the newest. */
function pickHead(
    tips: readonly UpdateRecord[],
    text: string | null,
): HeadNode | null {
    const tip = tips.find(({ src }) => src === text) ?? tips.at(-1);
    return tip ? headOf(tip) : null;
}

/** The update a history read from disk continues from, given its file's text. */
export const headIn = (
    fold: HistoryFold,
    diskText: string | null,
): HeadNode | null => pickHead(fold.tips, diskText);

/**
 * `head` once another writer added `arrived` to the history: the newest of
 * its tips when the file's text came with them, as a git pull brings both.
 * Otherwise the file still holds what `head` does, and it stays.
 */
export function headAfter(
    head: HeadNode | null,
    fold: HistoryFold,
    arrived: readonly HistoryRecord[],
    diskText: string | null,
): HeadNode | null {
    if (!arrived.some((r) => r.t === 'u' && r.src === diskText)) {
        return head;
    }
    const ids = new Set(arrived.map(({ id }) => id));
    return (
        pickHead(
            fold.tips.filter(({ id }) => ids.has(id)),
            diskText,
        ) ?? head
    );
}
