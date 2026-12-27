import type { RailRow } from './historyRails';

/** Horizontal distance between lanes, px, until the rails reach `MAX_WIDTH`. */
const LANE = 12;
/** The most of its row the rails take; more lanes than fit crowd together. */
const MAX_WIDTH = '30%';
/** Height of a row's marker centre below its top edge, px. */
const MARKER_Y = 11;

const laneClass = (lane: number) => `history-lane-${lane % 8}`;

/**
 * One row's slice of the rails with its node's marker. Lanes run in
 * percentages of the rails' width and the row's height, so rows of any height
 * join up at any width.
 */
export function RowRails({
    rail,
    width,
    starred,
    sounding,
}: {
    rail: RailRow;
    /** The lanes of the whole view, the same for every row. */
    width: number;
    starred: boolean;
    sounding: boolean;
}) {
    const lane = rail.lane;
    const x = (at: number) => `${((at + 0.5) / width) * 100}%`;
    const cx = x(lane);
    return (
        <svg
            className="history-rails"
            style={{ maxWidth: MAX_WIDTH, width: width * LANE }}
            aria-hidden="true"
            data-lane={lane}
        >
            {rail.through.map((l) => (
                <line
                    key={`t${l}`}
                    className={laneClass(l)}
                    x1={x(l)}
                    y1="0"
                    x2={x(l)}
                    y2="100%"
                />
            ))}
            {rail.into.map((l) => (
                <line
                    key={`i${l}`}
                    className={laneClass(l)}
                    x1={x(l)}
                    y1="0"
                    x2={cx}
                    y2={MARKER_Y}
                />
            ))}
            {rail.continues && (
                <line
                    className={laneClass(lane)}
                    x1={cx}
                    y1={MARKER_Y}
                    x2={cx}
                    y2="100%"
                />
            )}
            {sounding && (
                <circle
                    className="history-marker-sounding"
                    cx={cx}
                    cy={MARKER_Y}
                    r={6}
                />
            )}
            <circle
                className={
                    starred
                        ? 'history-marker-starred'
                        : `history-marker-update ${laneClass(lane)}`
                }
                cx={cx}
                cy={MARKER_Y}
                r={3.5}
            />
        </svg>
    );
}
