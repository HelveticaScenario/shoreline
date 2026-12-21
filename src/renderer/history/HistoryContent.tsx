import type { SessionSnapshot } from '../../shared/sessionTypes';
import type { EditorBuffer } from '../types/editor';
import { HistoryPanel } from './HistoryPanel';
import { historyTargetOf } from './historyTarget';

/** The History tab's content: the active buffer's history. */
export function HistoryContent({
    buffers,
    activeBufferId,
    workspaceRoot,
    session,
}: {
    buffers: readonly EditorBuffer[];
    activeBufferId: string | undefined;
    workspaceRoot: string | null;
    session: SessionSnapshot;
}) {
    // The main process reads a guest's histories from the host from the
    // moment it starts connecting.
    const guest = session.role === 'guest' && session.status !== 'disconnected';
    return (
        <HistoryPanel
            target={historyTargetOf(buffers, activeBufferId, workspaceRoot)}
            guest={guest}
        />
    );
}
