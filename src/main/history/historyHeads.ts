import { compareStamps } from '../../shared/historyOrder';
import type { HistoryFold } from './historyFold';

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

/**
 * The update a buffer holding `text` goes on from: the newest that played
 * it, or else the newest of all, as unsaved edits mostly follow that.
 */
export function headHolding(
    { updates }: HistoryFold,
    text: string | null,
): HeadNode | null {
    const newestFirst = [...updates.values()].sort((a, b) =>
        compareStamps(b, a),
    );
    const head = newestFirst.find(({ src }) => src === text) ?? newestFirst[0];
    return head ? headOf(head) : null;
}
