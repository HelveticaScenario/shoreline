import { Play } from 'lucide-react';
import type { HistoryRow } from '../../shared/historyTypes';
import { auditionNode, clickTrigger } from '../audition/auditionActions';
import { auditionLabel, playableNodeId } from './scenePadList';

/**
 * Plays `row` of `filePath`'s history at the next bar (Shift: next beat)
 * without touching the buffer; nothing for a save that never played.
 */
export function AuditionButton({
    filePath,
    row,
    labelled = false,
}: {
    filePath: string;
    row: HistoryRow;
    /** Says Play beside the icon. */
    labelled?: boolean;
}) {
    const nodeId = playableNodeId(row);
    if (nodeId === null) {
        return null;
    }
    return (
        <button
            className="history-audition"
            aria-label="Play this version"
            title="Play at the next bar without changing the buffer (Shift: next beat)"
            onClick={(event) => {
                // The row's own click opens the preview.
                event.stopPropagation();
                auditionNode(
                    { filePath, label: auditionLabel(row), nodeId },
                    clickTrigger(event),
                );
            }}
        >
            <Play size={12} aria-hidden />
            {labelled && 'Play'}
        </button>
    );
}
