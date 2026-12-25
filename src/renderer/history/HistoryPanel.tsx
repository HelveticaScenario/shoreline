import { useState } from 'react';
import type { HistoryRow } from '../../shared/historyTypes';
import { Checkbox, Tabs } from '../components/ui';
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

const TABS = [
    { id: 'all', label: 'All' },
    { id: 'starred', label: 'Starred' },
] as const;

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
            openHistoryPreview(target, row).catch((error: unknown) => {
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
            {body}
        </div>
    );
}
