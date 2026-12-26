import type { HistoryRow } from '../../shared/historyTypes';

const timeFormat = new Intl.DateTimeFormat(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
});
const dateFormat = new Intl.DateTimeFormat(undefined, {
    day: 'numeric',
    month: 'short',
});

/** The update's time, with its date unless it is today. */
export function formatTime(ts: number): string {
    const date = new Date(ts);
    if (Number.isNaN(date.getTime())) {
        // A file or a session host can send a time no date holds.
        return 'Unknown time';
    }
    const time = timeFormat.format(date);
    return date.toDateString() === new Date().toDateString()
        ? time
        : `${dateFormat.format(date)} ${time}`;
}

/** What a row says changed, as facet chips or a word when it names none. */
export function changeSummary(row: HistoryRow): string[] | string {
    if (row.prev === null) {
        return 'Start';
    }
    return row.facets.length > 0 ? row.facets : 'No named changes';
}

/** `row` in words, for a screen reader: its time, marks and what changed. */
export const rowName = (row: HistoryRow): string =>
    [
        formatTime(row.ts),
        row.starred ? 'starred' : [],
        row.labels,
        changeSummary(row),
    ]
        .flat()
        .join(', ');

/** How a facet chip is tinted: `+pad` added, `−lead` removed; not `+3 more`. */
export function facetTone(facet: string): 'accent' | 'error' | 'neutral' {
    if (facet.startsWith('−')) {
        return 'error';
    }
    return /^\+(?!\d+ more$)/.test(facet) ? 'accent' : 'neutral';
}
