import type { RailRow } from './historyRails';

/** Horizontal distance between lanes, px. */
const LANE = 12;
/** Height of a row's marker centre below its top edge, px. */
const MARKER_Y = 11;

const x = (lane: number) => LANE / 2 + lane * LANE;
const laneClass = (lane: number) => `history-lane-${lane % 8}`;

export type RailMarker = 'update' | 'save' | 'stash';

/**
 * One row's slice of the rails with its node's marker. Lines run in
 * percentages of the row's height, so rows of any height join up.
 */
export function RowRails({
    rail,
    width,
    marker,
    sounding,
}: {
    /** Null for a lone marker. */
    rail: RailRow | null;
    width: number;
    marker: RailMarker;
    sounding: boolean;
}) {
    const lane = rail?.lane ?? 0;
    const cx = x(lane);
    return (
        <svg
            className="history-rails"
            width={width * LANE}
            aria-hidden="true"
            data-lane={lane}
        >
            {rail?.through.map((l) => (
                <line
                    key={`t${l}`}
                    className={laneClass(l)}
                    x1={x(l)}
                    y1="0"
                    x2={x(l)}
                    y2="100%"
                />
            ))}
            {rail?.into.map((l) => (
                <line
                    key={`i${l}`}
                    className={laneClass(l)}
                    x1={x(l)}
                    y1="0"
                    x2={cx}
                    y2={MARKER_Y}
                />
            ))}
            {rail?.out.map((l) =>
                l === lane ? (
                    <line
                        key={`o${l}`}
                        className={laneClass(l)}
                        x1={cx}
                        y1={MARKER_Y}
                        x2={cx}
                        y2="100%"
                    />
                ) : (
                    <g key={`o${l}`} className={laneClass(l)}>
                        <line
                            x1={cx}
                            y1={MARKER_Y}
                            x2={x(l)}
                            y2={MARKER_Y + LANE}
                        />
                        <line
                            x1={x(l)}
                            y1={MARKER_Y + LANE}
                            x2={x(l)}
                            y2="100%"
                        />
                    </g>
                ),
            )}
            {sounding && (
                <circle
                    className="history-marker-sounding"
                    cx={cx}
                    cy={MARKER_Y}
                    r={6}
                />
            )}
            {marker === 'update' ? (
                <circle
                    className={`history-marker-update ${laneClass(lane)}`}
                    cx={cx}
                    cy={MARKER_Y}
                    r={3.5}
                />
            ) : (
                <rect
                    className={`history-marker-${marker}`}
                    x={cx - 3}
                    y={MARKER_Y - 3}
                    width={6}
                    height={6}
                    transform={`rotate(45 ${cx} ${MARKER_Y})`}
                />
            )}
        </svg>
    );
}
