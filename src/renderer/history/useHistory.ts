import { useEffect, useState } from 'react';
import type { HistoryView, TagEdit } from '../../shared/historyTypes';
import { isSamePath } from '../../shared/sessionPaths';
import electronAPI from '../electronAPI';

export type HistoryState =
    | { status: 'none' }
    | { status: 'loading' }
    /** `view` is null while the patch has no history yet. */
    | { status: 'ready'; view: HistoryView | null };

/**
 * The history of the patch at `target` (`historyTargetOf`), fetched while the
 * panel shows and fetched again after each change to it, on a session guest
 * the host's. `tag` changes an update's labels or star.
 */
export function useHistory(
    target: string | null,
    guest: boolean,
): { state: HistoryState; tag: (edit: TagEdit) => void } {
    const [fetched, setFetched] = useState<{
        target: string;
        view: HistoryView | null;
    } | null>(null);
    const [revision, setRevision] = useState(0);

    useEffect(() => {
        if (target === null) {
            return;
        }
        let current = true;
        electronAPI.history
            .get(target)
            .then((view) => {
                if (current) {
                    setFetched({ target, view });
                }
            })
            .catch((error: unknown) => {
                console.error('Failed to read the patch history:', error);
            });
        return () => {
            current = false;
        };
    }, [target, guest, revision]);

    useEffect(() => {
        if (target === null) {
            return;
        }
        return electronAPI.history.onChange((changed) => {
            if (isSamePath(changed, target)) {
                setRevision((r) => r + 1);
            }
        });
    }, [target]);

    const tag = (edit: TagEdit) => {
        if (target === null) {
            return;
        }
        electronAPI.history
            .tag(target, edit)
            .then(() => setRevision((r) => r + 1))
            .catch((error: unknown) => {
                console.error('Failed to tag the history update:', error);
            });
    };

    const state: HistoryState =
        target === null
            ? { status: 'none' }
            : fetched?.target === target
              ? { status: 'ready', view: fetched.view }
              : { status: 'loading' };
    return { state, tag };
}
