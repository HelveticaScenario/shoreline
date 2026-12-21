import { useState } from 'react';
import type { HistoryRow } from '../../shared/historyTypes';
import { openHistoryPreview, useHistoryPreview } from './historyPreviewStore';
import { HistoryRows } from './HistoryRows';
import {
    defaultViewKind,
    HISTORY_VIEW_KINDS,
    type HistoryViewKind,
    shownRows,
} from './historyViews';
import {
    type HistoryState,
    type HistoryTarget,
    useHistory,
} from './useHistory';
import './HistoryPanel.css';

const VIEW_STORAGE_KEY = 'modular_history_view';

/** The view last chosen, or null before any was. */
function readViewKind(): HistoryViewKind | null {
    try {
        const stored = window.localStorage.getItem(VIEW_STORAGE_KEY);
        return (
            HISTORY_VIEW_KINDS.find(({ kind }) => kind === stored)?.kind ?? null
        );
    } catch {
        return null;
    }
}

const EMPTY_MESSAGES: Record<
    Exclude<HistoryState['status'], 'ready' | 'loading'>,
    string
> = {
    none: 'Open a patch to see its history.',
    outside: 'Only patches in the workspace folder keep a history.',
    untitled: 'History starts when this buffer is first saved.',
};

function emptyViewMessage(kind: HistoryViewKind, guest: boolean): string {
    switch (kind) {
        case 'saves':
            return 'No saves yet.';
        case 'tagged':
            return guest
                ? 'Nothing tagged yet.'
                : 'Nothing tagged yet. Star or label a row from its menu.';
        case 'updates':
            return 'No updates yet.';
    }
}

/**
 * The History tab: the active patch's saves, tagged nodes and updates on
 * branch rails. A session guest browses the host's history read-only.
 */
export function HistoryPanel({
    target,
    guest,
}: {
    target: HistoryTarget;
    guest: boolean;
}) {
    const { state, tag } = useHistory(target, guest);
    const preview = useHistoryPreview();
    const open = (row: HistoryRow) => {
        if (target.kind === 'file') {
            openHistoryPreview(target.filePath, row, guest).catch(
                (error: unknown) => {
                    console.error('Failed to read the history node:', error);
                },
            );
        }
    };
    const [chosen, setChosen] = useState(readViewKind);
    const view = state.status === 'ready' ? state.view : null;
    const kind = chosen ?? (view ? defaultViewKind(view) : 'saves');
    const chooseKind = (next: HistoryViewKind) => {
        setChosen(next);
        try {
            window.localStorage.setItem(VIEW_STORAGE_KEY, next);
        } catch {
            // The choice then lasts until the panel closes.
        }
    };

    let body;
    if (state.status === 'loading') {
        body = null;
    } else if (state.status !== 'ready') {
        body = <p className="history-empty">{EMPTY_MESSAGES[state.status]}</p>;
    } else if (view === null) {
        body = (
            <p className="history-empty">
                No history yet. Running or saving this patch starts it.
            </p>
        );
    } else {
        const shown = shownRows(view, kind);
        body =
            shown.rows.length === 0 ? (
                <p className="history-empty">{emptyViewMessage(kind, guest)}</p>
            ) : (
                <HistoryRows
                    // Another file or view starts from its newest row.
                    key={JSON.stringify([target, kind])}
                    shown={shown}
                    guest={guest}
                    previewing={
                        target.kind === 'file' &&
                        preview?.filePath === target.filePath
                            ? preview.row.id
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
                {HISTORY_VIEW_KINDS.map(({ kind: k, label }) => (
                    <button
                        key={k}
                        role="tab"
                        aria-selected={k === kind}
                        className={k === kind ? 'active' : ''}
                        onClick={() => chooseKind(k)}
                    >
                        {label}
                    </button>
                ))}
            </div>
            {body}
        </div>
    );
}
