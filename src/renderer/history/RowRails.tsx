import type { RailRow } from './historyRails';

/** Horizontal distance between lanes, px. */
const LANE = 12;
/** Height of a row's marker centre below its top edge, px. */
const MARKER_Y = 11;

const x = (lane: number) => LANE / 2 + lane * LANE;
const laneClass = (lane: number) => `history-lane-${lane % 8}`;

/**
 * One row's slice of the rails with its node's marker. Lines run in
 * percentages of the row's height, so rows of any height join up.
 */
export function RowRails({
    rail,
    width,
    starred,
    sounding,
}: {
    rail: RailRow;
    width: number;
    starred: boolean;
    sounding: boolean;
}) {
    const lane = rail.lane;
    const cx = x(lane);
    return (
        <svg
            className="history-rails"
            width={width * LANE}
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
