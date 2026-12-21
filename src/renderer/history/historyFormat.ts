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

/** The node's time, with its date unless it is today. */
export function formatTime(ts: number): string {
    const date = new Date(ts);
    const time = timeFormat.format(date);
    return date.toDateString() === new Date().toDateString()
        ? time
        : `${dateFormat.format(date)} ${time}`;
}

/** What a row says changed, as facet chips or a word for saves and roots. */
export function changeSummary(row: HistoryRow): string[] | string {
    if (row.kind === 'save') {
        return row.stash ? 'Unsaved edits' : 'Saved';
    }
    if (row.parents.length === 0) {
        return 'Start';
    }
    return row.facets.length > 0 ? row.facets : 'No named changes';
}

/** How a facet chip is tinted: `+pad` added, `−lead` removed, `+3 more`. */
export function facetTone(facet: string): string {
    if (/^\+\d+ more$/.test(facet)) {
        return 'more';
    }
    return facet.startsWith('+')
        ? 'added'
        : facet.startsWith('−')
          ? 'removed'
          : 'changed';
}
