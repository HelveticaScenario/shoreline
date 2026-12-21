import { useEffect, useState } from 'react';
import type { HistoryView, TagEdit } from '../../shared/historyTypes';
import { isSamePath } from '../../shared/sessionPaths';
import electronAPI from '../electronAPI';

/** The buffer whose history the panel shows. */
export type HistoryTarget =
    | { kind: 'none' }
    | { kind: 'untitled' }
    | { kind: 'outside' }
    | { kind: 'file'; filePath: string };

export type HistoryState =
    | { status: 'none' | 'untitled' | 'outside' | 'loading' }
    /** `view` is null while the file has no history yet. */
    | { status: 'ready'; view: HistoryView | null };

/**
 * The history of `target`, fetched while the panel shows and fetched again
 * after each write to it, on a session guest the host's. `tag` changes a
 * node's labels or star.
 */
export function useHistory(
    target: HistoryTarget,
    guest: boolean,
): { state: HistoryState; tag: (edit: TagEdit) => void } {
    const filePath = target.kind === 'file' ? target.filePath : null;
    const [fetched, setFetched] = useState<{
        filePath: string;
        view: HistoryView | null;
    } | null>(null);
    const [revision, setRevision] = useState(0);

    useEffect(() => {
        if (filePath === null) {
            return;
        }
        let current = true;
        electronAPI.history
            .get(filePath)
            .then((view) => {
                if (current) {
                    setFetched({ filePath, view });
                }
            })
            .catch((error: unknown) => {
                console.error('Failed to read the patch history:', error);
            });
        return () => {
            current = false;
        };
    }, [filePath, guest, revision]);

    useEffect(() => {
        if (filePath === null) {
            return;
        }
        return electronAPI.history.onChange((changed) => {
            if (isSamePath(changed, filePath)) {
                setRevision((r) => r + 1);
            }
        });
    }, [filePath]);

    const tag = (edit: TagEdit) => {
        if (filePath === null) {
            return;
        }
        electronAPI.history
            .tag(filePath, edit)
            .then(() => setRevision((r) => r + 1))
            .catch((error: unknown) => {
                console.error('Failed to tag the history node:', error);
            });
    };

    const state: HistoryState =
        target.kind === 'file'
            ? fetched?.filePath === target.filePath
                ? { status: 'ready', view: fetched.view }
                : { status: 'loading' }
            : { status: target.kind };
    return { state, tag };
}
