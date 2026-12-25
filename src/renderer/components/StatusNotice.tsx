import { useEffect, useEffectEvent } from 'react';
import './StatusNotice.css';

/** How long a notice stays up. */
const NOTICE_MS = 4_000;

/** Something to tell the user. Showing the same words again takes a new one. */
export interface Notice {
    message: string;
}

/** A line over the editor that says something in passing, then goes. */
export function StatusNotice({
    notice,
    onExpire,
}: {
    notice: Notice | null;
    onExpire: () => void;
}) {
    const expire = useEffectEvent(onExpire);
    useEffect(() => {
        if (!notice) {
            return;
        }
        const timer = setTimeout(() => expire(), NOTICE_MS);
        return () => clearTimeout(timer);
    }, [notice]);

    if (!notice) {
        return null;
    }
    return (
        <div className="ui-status-pill status-notice" role="status">
            {notice.message}
        </div>
    );
}
