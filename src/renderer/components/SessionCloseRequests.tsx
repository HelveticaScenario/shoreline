import type { SessionCloseRequest } from '../../shared/sessionTypes';
import { sessionTabName } from '../session/sessionNotices';
import './NoticeCard.css';
import './SessionCloseRequests.css';

const listNames = new Intl.ListFormat('en', { type: 'conjunction' });

/**
 * Tabs with unsaved edits that guests asked the host to close. Nothing waits
 * on an answer, so everyone plays and edits on meanwhile.
 */
export function SessionCloseRequests({
    requests,
    onSave,
    onDiscard,
    onDecline,
}: {
    requests: readonly SessionCloseRequest[];
    onSave: (path: string) => void;
    onDiscard: (path: string) => void;
    onDecline: (path: string) => void;
}) {
    if (requests.length === 0) {
        return null;
    }
    return (
        <div className="session-close-requests">
            {requests.map(({ names, path }) => (
                <div
                    className="notice-card"
                    key={path}
                    role="alertdialog"
                    aria-label={`Close ${sessionTabName(path)}?`}
                >
                    {listNames.format(names)} asked to close{' '}
                    {sessionTabName(path)}. Save changes?
                    <div className="notice-card__actions">
                        <button
                            className="notice-card__btn"
                            onClick={() => onDecline(path)}
                        >
                            Cancel
                        </button>
                        <button
                            className="notice-card__btn"
                            onClick={() => onDiscard(path)}
                        >
                            Don&apos;t Save
                        </button>
                        <button
                            className="notice-card__btn notice-card__btn--primary"
                            onClick={() => onSave(path)}
                        >
                            Save
                        </button>
                    </div>
                </div>
            ))}
        </div>
    );
}
