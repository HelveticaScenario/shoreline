import { useVirtualizer } from '@tanstack/react-virtual';
import { Ellipsis, Star } from 'lucide-react';
import { type ReactNode, useRef, useState } from 'react';
import {
    HISTORY_NAME_MAX,
    type HistoryRow,
    type TagEdit,
} from '../../shared/historyTypes';
import { Badge, IconButton, TextInput } from '../components/ui';
import { useClosePanel } from '../keybindings/surfaceCommands';
import { formatTime } from './historyFormat';
import { type Naming, showHistoryRowMenu } from './historyRowMenu';
import type { ShownRow, ShownRows } from './historyViews';
import { RowRails } from './RowRails';
import { RowSummary } from './RowSummary';

const ESTIMATED_ROW_HEIGHT_PX = 48;

/** The field naming a label; Enter keeps the name, Escape or leaving it drops it. */
function LabelField({
    naming: { from = '', node },
    onTag,
    onClose,
}: {
    naming: Naming;
    onTag: (edit: TagEdit) => void;
    onClose: () => void;
}) {
    const submit = (typed: string) => {
        const name = typed.trim();
        if (name && name !== from) {
            onTag(
                from
                    ? {
                          kind: 'label',
                          name: from,
                          node,
                          op: 'rename',
                          to: name,
                      }
                    : { kind: 'label', name, node, op: 'set' },
            );
        }
        onClose();
    };
    useClosePanel(true, onClose);
    return (
        <TextInput
            className="history-label-field"
            aria-label="Label"
            placeholder="Label"
            defaultValue={from}
            maxLength={HISTORY_NAME_MAX}
            autoFocus
            onBlur={onClose}
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key === 'Enter') {
                    submit(event.currentTarget.value);
                }
            }}
        />
    );
}

function HistoryRowItem({
    shown: { rail, row, sounding },
    width,
    previewing,
    labelField,
    onMenu,
    onOpen,
}: {
    shown: ShownRow;
    width: number;
    /** The update is shown over the editor. */
    previewing: boolean;
    /** The field naming a label of this row, while it is open. */
    labelField: ReactNode;
    onMenu: () => void;
    onOpen: () => void;
}) {
    return (
        <div
            className="history-row"
            data-id={row.id}
            data-starred={row.starred || undefined}
            data-previewing={previewing || undefined}
            data-sounding={sounding || undefined}
            aria-current={sounding || undefined}
            tabIndex={0}
            title="Preview against the buffer"
            onClick={onOpen}
            onContextMenu={onMenu}
            onKeyDown={(event) => {
                if (
                    event.target === event.currentTarget &&
                    event.key === 'Enter'
                ) {
                    onOpen();
                }
            }}
        >
            <RowRails
                rail={rail}
                width={width}
                starred={row.starred}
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
                    {row.bar !== undefined && <span>bar {row.bar + 1}</span>}
                    {row.by !== undefined && (
                        <span className="history-row-by">{row.by}</span>
                    )}
                    {row.starred && (
                        <Star
                            className="history-row-star"
                            size={12}
                            aria-label="Starred"
                        />
                    )}
                    <IconButton
                        className="history-row-menu-button"
                        aria-label="Star or label"
                        aria-haspopup="menu"
                        title="Star or label"
                        onClick={(event) => {
                            event.stopPropagation();
                            onMenu();
                        }}
                    >
                        <Ellipsis size={14} aria-hidden />
                    </IconButton>
                </div>
                {(row.labels.length > 0 || labelField) && (
                    <div className="history-row-tags">
                        {row.labels.map((label) => (
                            <Badge
                                key={label}
                                className="history-chip history-chip-label"
                            >
                                {label}
                            </Badge>
                        ))}
                        {labelField}
                    </div>
                )}
                <RowSummary row={row} />
            </div>
        </div>
    );
}

/**
 * The rows of a history view, of which only those near the viewport are
 * mounted. `useVirtualizer` returns a mutable instance whose methods read
 * fresh state on every render, so React Compiler must not memoize what is
 * derived from it.
 */
export function HistoryRows({
    shown: { rows, width },
    previewing,
    onTag,
    onOpen,
}: {
    shown: ShownRows;
    /** The id of the update shown over the editor. */
    previewing: string | undefined;
    onTag: (edit: TagEdit) => void;
    onOpen: (row: HistoryRow) => void;
}) {
    'use no memo';
    const scrollRef = useRef<HTMLDivElement>(null);
    const [naming, setNaming] = useState<Naming | null>(null);
    // oxlint-disable-next-line react-hooks-js/incompatible-library
    const virtualizer = useVirtualizer({
        count: rows.length,
        estimateSize: () => ESTIMATED_ROW_HEIGHT_PX,
        getItemKey: (index) => rows[index].row.id,
        getScrollElement: () => scrollRef.current,
        overscan: 10,
    });
    return (
        <div className="history-rows" ref={scrollRef}>
            <div
                role="list"
                aria-label="History"
                className="history-rows-all"
                style={{ height: virtualizer.getTotalSize() }}
            >
                {virtualizer.getVirtualItems().map((item) => {
                    const { row } = rows[item.index];
                    return (
                        <div
                            key={item.key}
                            ref={virtualizer.measureElement}
                            role="listitem"
                            aria-setsize={rows.length}
                            aria-posinset={item.index + 1}
                            data-index={item.index}
                            className="history-rows-item"
                            style={{ transform: `translateY(${item.start}px)` }}
                        >
                            <HistoryRowItem
                                shown={rows[item.index]}
                                width={width}
                                previewing={previewing === row.id}
                                labelField={
                                    naming?.node === row.id && (
                                        <LabelField
                                            naming={naming}
                                            onTag={onTag}
                                            onClose={() => setNaming(null)}
                                        />
                                    )
                                }
                                onMenu={() =>
                                    showHistoryRowMenu(row, onTag, setNaming)
                                }
                                onOpen={() => onOpen(row)}
                            />
                        </div>
                    );
                })}
            </div>
        </div>
    );
}
