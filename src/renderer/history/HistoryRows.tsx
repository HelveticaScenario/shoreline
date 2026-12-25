import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual';
import { Ellipsis, Star } from 'lucide-react';
import {
    type KeyboardEvent,
    type ReactNode,
    useCallback,
    useRef,
    useState,
} from 'react';
import { flushSync } from 'react-dom';
import {
    HISTORY_NAME_MAX,
    type HistoryRow,
    type TagEdit,
} from '../../shared/historyTypes';
import { Badge, IconButton, TextInput } from '../components/ui';
import { useClosePanel } from '../keybindings/surfaceCommands';
import { formatTime, rowName } from './historyFormat';
import { type Naming, showHistoryRowMenu } from './historyRowMenu';
import type { ShownRow, ShownRows } from './historyViews';
import { RowRails } from './RowRails';
import { RowSummary } from './RowSummary';

const ESTIMATED_ROW_HEIGHT_PX = 48;
/** Room above the first row and below the last. */
const LIST_PADDING_PX = 4;

/** The keys that move the focus through the rows, and by how many. */
const ROW_STEPS: Readonly<Record<string, number>> = {
    ArrowDown: 1,
    ArrowUp: -1,
    End: Infinity,
    Home: -Infinity,
};

/** The field naming a label; Enter keeps the name, Escape or leaving it drops it. */
function LabelField({
    naming: { from = '', node },
    onTag,
    onClose,
    onDone,
}: {
    naming: Naming;
    onTag: (edit: TagEdit) => void;
    onClose: () => void;
    /** Closes the field and gives the focus back to its row. */
    onDone: () => void;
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
        onDone();
    };
    useClosePanel(true, onDone);
    return (
        <TextInput
            className="history-label-field"
            aria-label="Label"
            placeholder="Label"
            defaultValue={from}
            maxLength={HISTORY_NAME_MAX}
            autoFocus
            onBlur={onClose}
            onKeyDown={(event) => {
                // The keys that move through the rows move through the name.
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
    isTabStop,
    labelField,
    onFocus,
    onMenu,
    onOpen,
}: {
    shown: ShownRow;
    width: number;
    /** The update is shown over the editor. */
    previewing: boolean;
    /** Tab reaches this row; the arrow keys reach the others from it. */
    isTabStop: boolean;
    /** The field naming a label of this row, while it is open. */
    labelField: ReactNode;
    onFocus: () => void;
    onMenu: () => void;
    onOpen: () => void;
}) {
    const tabIndex = isTabStop ? 0 : -1;
    return (
        <div
            className="history-row"
            data-id={row.id}
            data-starred={row.starred || undefined}
            data-previewing={previewing || undefined}
            data-sounding={sounding || undefined}
            onContextMenu={onMenu}
            onFocus={onFocus}
        >
            <RowRails
                rail={rail}
                width={width}
                starred={row.starred}
                sounding={sounding}
            />
            <div className="history-row-body">
                <div className="history-row-meta">
                    <button
                        type="button"
                        className="history-row-open"
                        tabIndex={tabIndex}
                        aria-current={sounding || undefined}
                        aria-label={rowName(row)}
                        title="Preview against the buffer"
                        onClick={onOpen}
                    >
                        {formatTime(row.ts)}
                    </button>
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
                            role="img"
                            aria-label="Starred"
                        />
                    )}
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
            <IconButton
                className="history-row-menu-button"
                tabIndex={tabIndex}
                aria-label="Star or label"
                aria-haspopup="menu"
                title="Star or label"
                onClick={onMenu}
            >
                <Ellipsis size={14} aria-hidden />
            </IconButton>
        </div>
    );
}

/**
 * The rows of a history view, of which only those near the viewport and the
 * one Tab reaches are mounted. `useVirtualizer` returns a mutable instance
 * whose methods read fresh state on every render, so React Compiler must not
 * memoize what is derived from it.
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
    /** The id of the row that had the focus last. */
    const [focused, setFocused] = useState<string | null>(null);
    const tabStop = Math.max(
        0,
        rows.findIndex(({ row }) => row.id === focused),
    );
    const getItemKey = useCallback(
        (index: number) => rows[index].row.id,
        [rows],
    );
    // oxlint-disable-next-line react-hooks-js/incompatible-library
    const virtualizer = useVirtualizer({
        count: rows.length,
        estimateSize: () => ESTIMATED_ROW_HEIGHT_PX,
        getItemKey,
        getScrollElement: () => scrollRef.current,
        overscan: 10,
        paddingEnd: LIST_PADDING_PX,
        paddingStart: LIST_PADDING_PX,
        // Scrolled out of view, a row keeps the focus and its label field.
        rangeExtractor: (range) =>
            [...new Set([...defaultRangeExtractor(range), tabStop])].sort(
                (a, b) => a - b,
            ),
    });
    const focusRow = (index: number) => {
        // Mounts the row first.
        flushSync(() => setFocused(rows[index].row.id));
        virtualizer.scrollToIndex(index);
        scrollRef.current
            ?.querySelector<HTMLElement>(
                `[data-index="${index}"] .history-row-open`,
            )
            ?.focus({ preventScroll: true });
    };
    const moveFocus = (event: KeyboardEvent) => {
        const step = ROW_STEPS[event.key];
        if (step !== undefined) {
            event.preventDefault();
            focusRow(Math.min(Math.max(tabStop + step, 0), rows.length - 1));
        }
    };
    return (
        <div className="history-rows" ref={scrollRef}>
            <div
                role="list"
                aria-label="History"
                className="history-rows-all"
                style={{ height: virtualizer.getTotalSize() }}
                onKeyDown={moveFocus}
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
                                isTabStop={item.index === tabStop}
                                labelField={
                                    naming?.node === row.id && (
                                        <LabelField
                                            naming={naming}
                                            onTag={onTag}
                                            onClose={() => setNaming(null)}
                                            onDone={() => {
                                                setNaming(null);
                                                focusRow(item.index);
                                            }}
                                        />
                                    )
                                }
                                onFocus={() => setFocused(row.id)}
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
