import React from 'react';

import type { ChangePhase } from '../inlinePanel/gestures';
import { type Curve, convertCurve } from './keyframesMath';
import type { KeyframeView } from './keyframesModel';

/** Grid divisions the toolbar offers; 0 turns snapping off. */
export const GRID_DIVISIONS = [0, 3, 4, 6, 8, 12, 16, 32];

export interface KeyframesToolbarProps {
    points: KeyframeView[];
    laneCount: number;
    lane: number;
    selected: number | null;
    grid: number;
    /** Neighbouring cubics keep their handles in line through a keyframe. */
    link: boolean;
    editable: boolean;
    onLane: (lane: number) => void;
    onGrid: (division: number) => void;
    onLink: (link: boolean) => void;
    onCurve: (index: number, curve: Curve, phase: ChangePhase) => void;
    onSplit: (index: number) => void;
    onRemove: (index: number) => void;
}

function gridLabel(division: number): string {
    return division === 0 ? 'off' : `1/${division}`;
}

export function KeyframesToolbar(
    props: KeyframesToolbarProps,
): React.ReactElement {
    const { points, selected } = props;
    const point = selected === null ? null : points[selected];
    const hasSegment = selected !== null && selected < points.length - 1;
    return (
        <div className="keyframes-toolbar">
            {props.laneCount > 1 && (
                <div className="keyframes-lanes">
                    {Array.from({ length: props.laneCount }, (_, l) => (
                        <button
                            key={l}
                            className={
                                l === props.lane
                                    ? 'keyframes-lane keyframes-lane-active'
                                    : 'keyframes-lane'
                            }
                            title={`Edit lane ${l + 1}`}
                            onClick={() => props.onLane(l)}
                        >
                            {l + 1}
                        </button>
                    ))}
                </div>
            )}
            <label
                className="keyframes-field"
                title="Snap positions to a grid; Shift drags off it"
            >
                grid
                <select
                    value={props.grid}
                    onChange={(e) => props.onGrid(Number(e.target.value))}
                >
                    {GRID_DIVISIONS.map((d) => (
                        <option key={d} value={d}>
                            {gridLabel(d)}
                        </option>
                    ))}
                </select>
            </label>
            <label
                className="keyframes-field"
                title="Keep neighbouring cubic handles in line through their keyframe; Shift-drag a handle to mirror its neighbour"
            >
                <input
                    type="checkbox"
                    checked={props.link}
                    onChange={(e) => props.onLink(e.target.checked)}
                />
                link
            </label>
            {hasSegment && (
                <label
                    className="keyframes-field"
                    title="The curve from this keyframe to the next; drag its handles on the graph to shape it"
                >
                    curve
                    <select
                        value={point!.curve.kind}
                        disabled={point!.curveLocked}
                        onChange={(e) =>
                            props.onCurve(
                                selected,
                                convertCurve(
                                    point!.curve,
                                    e.target.value as Curve['kind'],
                                ),
                                'commit',
                            )
                        }
                    >
                        <option value="bend">bend</option>
                        <option value="quadratic">quadratic</option>
                        <option value="cubic">cubic</option>
                        <option value="step">step</option>
                    </select>
                    {point!.curveLocked && (
                        <span className="keyframes-driven">live</span>
                    )}
                </label>
            )}
            {point && (
                <span className="keyframes-readout">
                    <span
                        title={
                            point.timed
                                ? undefined
                                : 'spaced evenly between its neighbours'
                        }
                    >
                        {point.position.toFixed(3)}
                        {point.timed ? '' : ' (even)'}
                    </span>
                    <span
                        className={
                            point.driven ? 'keyframes-driven' : undefined
                        }
                    >
                        {point.value.toFixed(3)} V
                    </span>
                </span>
            )}
            <span className="keyframes-actions">
                {point && point.shared && props.laneCount > 1 && (
                    <button
                        className="keyframes-button"
                        title="Give each lane its own copy of this value"
                        onClick={() => props.onSplit(selected!)}
                    >
                        split
                    </button>
                )}
                {point && points.length > 1 && (
                    <button
                        className="keyframes-button"
                        title="Remove this keyframe (Delete)"
                        onClick={() => props.onRemove(selected!)}
                    >
                        ✕
                    </button>
                )}
            </span>
        </div>
    );
}
