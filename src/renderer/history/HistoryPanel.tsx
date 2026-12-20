import { Star } from 'lucide-react';
import { type KeyboardEvent, useState } from 'react';
import type { HistoryRow, TagEdit } from '../../shared/historyTypes';
import { AuditionChip } from '../audition/AuditionChip';
import { clickTrigger } from '../audition/auditionActions';
import { isTextEntry } from '../keybindings/surfaceCommands';
import { AuditionButton } from './AuditionButton';
import { formatTime } from '../../shared/historyFormat';
import { HistoryRowMenu } from './HistoryRowMenu';
import { openHistoryPreview, usePatchPreview } from './patchPreviewStore';
import {
    HISTORY_VIEW_KINDS,
    type HistoryViewKind,
    type ShownRow,
    shownRows,
} from './historyViews';
import { RowRails } from './RowRails';
import { SongButton } from '../song/SongButton';
import { songTargetOf } from '../song/songCommands';
import { cueRefOf, setCueDragData } from '../song/songDrop';
import { RowSummary } from './RowSummary';
import { ScenePads } from './ScenePads';
import { launchPad, padDigit, scenePads } from './scenePadList';
import {
    type HistoryState,
    type HistoryTarget,
    useHistory,
} from './useHistory';
import './HistoryPanel.css';

const VIEW_STORAGE_KEY = 'modular_history_view';

function readViewKind(): HistoryViewKind {
    try {
        const stored = window.localStorage.getItem(VIEW_STORAGE_KEY);
        return (
            HISTORY_VIEW_KINDS.find(({ kind }) => kind === stored)?.kind ??
            'saves'
        );
    } catch {
        return 'saves';
    }
}

function HistoryRowItem({
    filePath,
    shown,
    width,
    guest,
    previewing,
    onTag,
    onOpen,
}: {
    filePath: string;
    shown: ShownRow;
    width: number;
    guest: boolean;
    /** The node is shown over the editor. */
    previewing: boolean;
    onTag: (edit: TagEdit) => void;
    onOpen: (row: HistoryRow) => void;
}) {
    const { row, rail, sounding } = shown;
    return (
        <li
            className="history-row"
            data-id={row.id}
            data-previewing={previewing || undefined}
            tabIndex={0}
            title="Preview against the buffer; drag into a song script to cue it"
            draggable
            onDragStart={(event) =>
                setCueDragData(event.dataTransfer, cueRefOf(row))
            }
            onClick={(event) => {
                // The tag menu's clicks are its own.
                if (!(event.target as Element).closest('.history-row-menu')) {
                    onOpen(row);
                }
            }}
            onKeyDown={(event) => {
                if (
                    event.target === event.currentTarget &&
                    event.key === 'Enter'
                ) {
                    onOpen(row);
                }
            }}
            data-kind={row.stash ? 'stash' : row.kind}
            data-sounding={sounding || undefined}
            aria-current={sounding || undefined}
        >
            <RowRails
                rail={rail}
                width={width}
                marker={row.stash ? 'stash' : row.kind}
                sounding={sounding}
            />
            <div className="history-row-body">
                <div className="history-row-meta">
                    <span className="history-row-time">
                        {formatTime(row.ts)}
                    </span>
                    {row.bpm !== undefined && (
                        <span>{Math.round(row.bpm * 10) / 10} bpm</span>
                    )}
                    {row.bar !== undefined && <span>bar {row.bar}</span>}
                    {row.by && <span className="history-row-by">{row.by}</span>}
                    {row.starred && (
                        <Star
                            className="history-row-star"
                            size={12}
                            aria-label="Starred"
                        />
                    )}
                    <AuditionButton filePath={filePath} row={row} />
                    {!guest && <HistoryRowMenu row={row} onTag={onTag} />}
                </div>
                {(row.labels.length > 0 || row.scenes.length > 0) && (
                    <div className="history-row-tags">
                        {row.scenes.map((scene) => (
                            <span
                                key={`scene:${scene}`}
                                className="history-chip history-chip-scene"
                                title="Scene"
                            >
                                {scene}
                            </span>
                        ))}
                        {row.labels.map((label) => (
                            <span
                                key={`label:${label}`}
                                className="history-chip history-chip-label"
                            >
                                {label}
                            </span>
                        ))}
                    </div>
                )}
                <RowSummary row={row} />
            </div>
        </li>
    );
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
                : "Nothing tagged yet. Star, label or name a scene from a row's menu.";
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
    const opened = usePatchPreview();
    const preview = opened?.kind === 'node' ? opened : null;
    const filePath = target.kind === 'file' ? target.filePath : null;
    const open = (row: HistoryRow) => {
        if (filePath !== null) {
            openHistoryPreview(filePath, row, guest).catch((error: unknown) => {
                console.error('Failed to read the history node:', error);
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

    const pads =
        filePath !== null && state.status === 'ready'
            ? scenePads(state.view)
            : [];
    /** Digits launch pads, Shift at the next beat, outside text fields. */
    const launchDigit = (event: KeyboardEvent) => {
        const digit = padDigit(event.code);
        if (
            digit === null ||
            filePath === null ||
            pads.length === 0 ||
            event.ctrlKey ||
            event.metaKey ||
            event.altKey ||
            isTextEntry(event.target as Element)
        ) {
            return;
        }
        if (launchPad(filePath, pads, digit, clickTrigger(event))) {
            event.preventDefault();
        }
    };

    let body;
    if (state.status === 'loading') {
        body = null;
    } else if (state.status !== 'ready') {
        body = <p className="history-empty">{EMPTY_MESSAGES[state.status]}</p>;
    } else if (state.view === null || filePath === null) {
        body = (
            <p className="history-empty">
                No history yet. Running or saving this patch starts it.
            </p>
        );
    } else {
        const shown = shownRows(state.view, kind);
        body =
            shown.rows.length === 0 ? (
                <p className="history-empty">{emptyViewMessage(kind, guest)}</p>
            ) : (
                <ol className="history-rows" aria-label="History">
                    {shown.rows.map((row) => (
                        <HistoryRowItem
                            key={row.row.id}
                            filePath={filePath}
                            shown={row}
                            width={shown.width}
                            guest={guest}
                            previewing={
                                preview?.filePath === filePath &&
                                preview.row.id === row.row.id
                            }
                            onTag={tag}
                            onOpen={open}
                        />
                    ))}
                </ol>
            );
    }

    return (
        // Focusable, so a click anywhere in the panel lets its digits launch pads.
        <div className="history-panel" tabIndex={-1} onKeyDown={launchDigit}>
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
            <div className="history-now">
                <AuditionChip />
                <SongButton
                    target={songTargetOf(target)}
                    className="song-button history-song"
                />
            </div>
            {filePath !== null && pads.length > 0 && (
                <ScenePads filePath={filePath} pads={pads} />
            )}
            {body}
        </div>
    );
}
