import { useState } from 'react';
import { Checkbox, Tabs } from '../components/ui';
import { HISTORY_VIEW_KINDS, type HistoryViewKind } from './historyViews';
import { PatchHistory } from './PatchHistory';
import './HistoryPanel.css';

const VIEW_STORAGE_KEY = 'modular_history_view';

/** The view last chosen. */
function readViewKind(): HistoryViewKind {
    try {
        const stored = window.localStorage.getItem(VIEW_STORAGE_KEY);
        return HISTORY_VIEW_KINDS.find((kind) => kind === stored) ?? 'all';
    } catch {
        return 'all';
    }
}

const TABS = [
    { id: 'all', label: 'All' },
    { id: 'starred', label: 'Starred' },
] as const;

/**
 * The History tab: what the active patch has played, on branch rails. A
 * session guest browses and marks the host's history but restores nothing.
 */
export function HistoryPanel({
    target,
    guest,
}: {
    /** The patch whose history shows (`historyTargetOf`). */
    target: string | null;
    guest: boolean;
}) {
    const [kind, setKind] = useState(readViewKind);
    const chooseKind = (next: HistoryViewKind) => {
        setKind(next);
        try {
            window.localStorage.setItem(VIEW_STORAGE_KEY, next);
        } catch {
            // The choice then lasts until the panel closes.
        }
    };

    return (
        <div className="history-panel">
            <Tabs
                tabs={TABS}
                value={kind === 'all' ? 'all' : 'starred'}
                onChange={chooseKind}
                ariaLabel="History views"
            />
            {kind !== 'all' && (
                <Checkbox
                    wrapperClassName="history-labelled-only"
                    label="Labelled only"
                    checked={kind === 'labelled'}
                    onCheckedChange={(checked) =>
                        chooseKind(checked ? 'labelled' : 'starred')
                    }
                />
            )}
            {target === null ? (
                <p className="history-empty">
                    Open a patch to see its history.
                </p>
            ) : (
                <PatchHistory
                    // A guest's untitled buffers have the ids of the host's.
                    key={JSON.stringify([target, guest])}
                    target={target}
                    kind={kind}
                />
            )}
        </div>
    );
}
