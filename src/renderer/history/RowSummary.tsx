import type { HistoryRow } from '../../shared/historyTypes';
import { Badge } from '../components/ui';
import { changeSummary, facetTone } from './historyFormat';

/** What an update changed: its facet chips, or a word when it names none. */
export function RowSummary({ row }: { row: HistoryRow }) {
    const summary = changeSummary(row);
    return typeof summary === 'string' ? (
        <div className="history-row-summary">{summary}</div>
    ) : (
        <div className="history-row-facets">
            {summary.map((facet) => (
                <Badge
                    key={facet}
                    className="history-chip"
                    tone={facetTone(facet)}
                    variant="outline"
                >
                    {facet}
                </Badge>
            ))}
        </div>
    );
}
