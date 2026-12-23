import { useState } from 'react';
import type { HistoryRow } from '../../shared/historyTypes';
import { openHistoryPreview, useHistoryPreview } from './historyPreviewStore';
import { HistoryRows } from './HistoryRows';
import {
    HISTORY_VIEW_KINDS,
    type HistoryViewKind,
    shownRows,
} from './historyViews';
import { useHistory } from './useHistory';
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

const EMPTY_VIEW_MESSAGES: Record<HistoryViewKind, string> = {
    all: 'No updates yet.',
    labelled: 'Nothing labelled yet. Label a row from its menu.',
    starred: 'Nothing starred yet. Saving stars what the patch plays.',
};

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
    const { state, tag } = useHistory(target, guest);
    const preview = useHistoryPreview();
    const open = (row: HistoryRow) => {
        if (target !== null) {
            openHistoryPreview(target, row, guest).catch((error: unknown) => {
                console.error('Failed to read the history update:', error);
            });
        }
    };
    const [kind, setKind] = useState(readViewKind);
    const chooseKind = (next: HistoryViewKind) => {
        setKind(next);
        try {
            window.localStorage.setItem(VIEW_STORAGE_KEY, next);
        } catch {
            // The choice then lasts until the panel closes.
        }
    };

    let body;
    if (state.status === 'loading') {
        body = null;
    } else if (state.status === 'none') {
        body = (
            <p className="history-empty">Open a patch to see its history.</p>
        );
    } else if (state.view === null) {
        body = (
            <p className="history-empty">
                No history yet. Playing this patch starts it.
            </p>
        );
    } else {
        const shown = shownRows(state.view, kind);
        body =
            shown.rows.length === 0 ? (
                <p className="history-empty">{EMPTY_VIEW_MESSAGES[kind]}</p>
            ) : (
                <HistoryRows
                    // Another patch or view starts from its newest row.
                    key={JSON.stringify([target, kind])}
                    shown={shown}
                    previewing={
                        preview?.filePath === target
                            ? preview?.row.id
                            : undefined
                    }
                    onTag={tag}
                    onOpen={open}
                />
            );
    }

    return (
        <div className="history-panel">
            <div
                className="history-view-switcher"
                role="tablist"
                aria-label="History views"
            >
                <button
                    role="tab"
                    aria-selected={kind === 'all'}
                    className={kind === 'all' ? 'active' : ''}
                    onClick={() => chooseKind('all')}
                >
                    All
                </button>
                <button
                    role="tab"
                    aria-selected={kind !== 'all'}
                    className={kind === 'all' ? '' : 'active'}
                    onClick={() => {
                        if (kind === 'all') {
                            chooseKind('starred');
                        }
                    }}
                >
                    Starred
                </button>
            </div>
            {kind !== 'all' && (
                <label className="history-labelled-only">
                    <input
                        type="checkbox"
                        checked={kind === 'labelled'}
                        onChange={({ target: { checked } }) =>
                            chooseKind(checked ? 'labelled' : 'starred')
                        }
                    />
                    Labelled only
                </label>
            )}
            {body}
        </div>
    );
}
