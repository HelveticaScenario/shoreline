import type { SessionCloseRequest } from '../../shared/sessionTypes';
import { sessionTabName } from '../session/sessionNotices';
import { Banner, Button } from './ui';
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
                <Banner
                    key={path}
                    tone="info"
                    placement="toast"
                    className="session-close-request"
                    role="alertdialog"
                    aria-label={`Close ${sessionTabName(path)}?`}
                    actions={
                        <>
                            <Button size="sm" onClick={() => onDecline(path)}>
                                Cancel
                            </Button>
                            <Button size="sm" onClick={() => onDiscard(path)}>
                                Don&apos;t Save
                            </Button>
                            <Button
                                size="sm"
                                variant="primary"
                                onClick={() => onSave(path)}
                            >
                                Save
                            </Button>
                        </>
                    }
                >
                    {listNames.format(names)} asked to close{' '}
                    {sessionTabName(path)}. Save changes?
                </Banner>
            ))}
        </div>
    );
}
