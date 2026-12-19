import type { HistoryRow } from '../../shared/historyTypes';
import { changeSummary, facetTone } from '../../shared/historyFormat';

/** What a node changed: its facet chips, or a word for saves and roots. */
export function RowSummary({ row }: { row: HistoryRow }) {
    const summary = changeSummary(row);
    return typeof summary === 'string' ? (
        <div className="history-row-summary">{summary}</div>
    ) : (
        <div className="history-row-facets">
            {summary.map((facet) => (
                <span
                    key={facet}
                    className={`history-chip history-facet-${facetTone(facet)}`}
                >
                    {facet}
                </span>
            ))}
        </div>
    );
}
