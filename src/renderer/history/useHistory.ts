import { useEffect, useState } from 'react';
import type { HistoryView } from '../../shared/historyTypes';
import { isSamePath } from '../../shared/sessionPaths';
import electronAPI from '../electronAPI';

export interface ReadHistory {
    /** The history as last read: null while the patch has none, undefined until it is read. */
    view?: HistoryView | null;
    /** The newest read failed, so `view` may be missing or old. */
    failed: boolean;
}

/**
 * The history of the patch at `target`, the same one for as long as the
 * component shows. It is read again after each change, one read at a time, so
 * changes that come faster than the answers still show.
 */
export function useHistory(
    target: string,
): ReadHistory & { retry: () => void } {
    const [read, setRead] = useState<ReadHistory>({ failed: false });
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
        let isCurrent = true;
        let isReading = false;
        let isStale = false;
        const refresh = async () => {
            isStale = true;
            if (isReading) {
                return;
            }
            isReading = true;
            while (isStale) {
                isStale = false;
                const next = await electronAPI.history.get(target).then(
                    (view): ReadHistory => ({ failed: false, view }),
                    (error: unknown) => {
                        console.error(
                            'Failed to read the patch history:',
                            error,
                        );
                        return null;
                    },
                );
                if (isCurrent) {
                    setRead((last) => next ?? { ...last, failed: true });
                }
            }
            isReading = false;
        };
        const unsubscribe = electronAPI.history.onChange((changed) => {
            if (isSamePath(changed, target)) {
                void refresh();
            }
        });
        void refresh();
        return () => {
            isCurrent = false;
            isStale = false;
            unsubscribe();
        };
    }, [target, attempt]);

    return { ...read, retry: () => setAttempt((n) => n + 1) };
}
