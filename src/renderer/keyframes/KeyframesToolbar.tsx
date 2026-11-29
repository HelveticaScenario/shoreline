import { Keyboard, Pencil } from 'lucide-react';
import React from 'react';

import type { ChangePhase } from '../inlinePanel/gestures';
import { type Curve, convertCurve } from './keyframesCurve';
import type { KeyframeView } from './keyframesModel';
import type { PenSettings } from './keyframesPanelRuntime';
import { PEN_MODES, type PenMode } from './keyframesPen';

/**
 * The curve the picker gives a segment: its shape carried into `kind`, or,
 * for a straight segment, a visible bend or quadratic to start from.
 */
function pickCurve(point: KeyframeView, kind: Curve['kind'], next: number) {
    if (!point.curveWritten && kind === 'bend') {
        return { bend: 2.5, kind } as const;
    }
    if (!point.curveWritten && kind === 'quadratic') {
        return { angle: 0, kind, length: 2.5 } as const;
    }
    return convertCurve(point.curve, kind, point.value, next);
}

/** Grid divisions the toolbar offers; 0 turns snapping off. */
export const GRID_DIVISIONS = [0, 3, 4, 6, 8, 12, 16, 32];

export interface KeyframesToolbarProps {
    points: KeyframeView[];
    laneCount: number;
    lane: number;
    selected: number | null;
    grid: number;
    pen: PenSettings;
    onPen: (pen: PenSettings) => void;
    help: boolean;
    onHelp: (help: boolean) => void;
    wrap: boolean;
    editable: boolean;
    onLane: (lane: number) => void;
    onGrid: (division: number) => void;
    onWrap: (wrap: boolean) => void;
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
    const hasSegment =
        selected !== null &&
        points.length > 1 &&
        selected < (props.wrap ? points.length : points.length - 1);
    return (
        <div className="inline-panel-toolbar keyframes-toolbar">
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
            <span
                className="keyframes-field"
                title="Draw on the grid: each cell a step, or a ramp from or to the centre"
            >
                <button
                    className={
                        props.pen.on
                            ? 'keyframes-button keyframes-button-active'
                            : 'keyframes-button'
                    }
                    aria-pressed={props.pen.on}
                    aria-label="Pen"
                    title="Pen"
                    onClick={() =>
                        props.onPen({ ...props.pen, on: !props.pen.on })
                    }
                >
                    <Pencil size={13} strokeWidth={1.75} aria-hidden />
                </button>
                <select
                    value={props.pen.mode}
                    onChange={(e) =>
                        props.onPen({
                            mode: e.target.value as PenMode,
                            on: true,
                        })
                    }
                >
                    {PEN_MODES.map(({ label, mode }) => (
                        <option key={mode} value={mode}>
                            {label}
                        </option>
                    ))}
                </select>
            </span>
            <label
                className="keyframes-field"
                title="Curve from the last keyframe across the loop into the first, shaped by the last keyframe's curve"
            >
                <input
                    type="checkbox"
                    checked={props.wrap}
                    onChange={(e) => props.onWrap(e.target.checked)}
                />
                wrap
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
                                pickCurve(
                                    point!,
                                    e.target.value as Curve['kind'],
                                    points[(selected + 1) % points.length]
                                        .value,
                                ),
                                'commit',
                            )
                        }
                    >
                        <option value="bend">bend</option>
                        <option value="quadratic">quadratic</option>
                        <option value="cubic">cubic</option>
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
                <button
                    className={
                        props.help
                            ? 'keyframes-button keyframes-button-active'
                            : 'keyframes-button'
                    }
                    aria-pressed={props.help}
                    aria-label="Shortcuts"
                    title="Mouse and keyboard shortcuts (?)"
                    onClick={() => props.onHelp(!props.help)}
                >
                    <Keyboard size={13} strokeWidth={1.75} aria-hidden />
                </button>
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
