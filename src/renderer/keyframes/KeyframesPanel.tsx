import React, { useEffect, useMemo, useRef, useState } from 'react';

import { fitCanvas } from '../inlinePanel/canvas';
import type { ChangePhase } from '../inlinePanel/gestures';
import { PanelBadges } from '../inlinePanel/PanelBadges';
import { useElementWidth } from '../inlinePanel/useElementWidth';
import {
    type KeyframesGeometry,
    drawKeyframes,
    makeGeometry,
    readKeyframesColors,
} from './keyframesCanvas';
import { curveHandles } from './keyframesHandles';
import type { Curve } from './keyframesCurve';
import type { KeyframeView } from './keyframesModel';
import type { KeyframeMove, PenSettings } from './keyframesPanelRuntime';
import { KeyframesToolbar } from './KeyframesToolbar';
import { KEYFRAMES_SHORTCUTS } from './keyframesShortcuts';
import { useKeyframesGestures } from './useKeyframesGestures';
import '../inlinePanel/InlinePanel.css';
import './KeyframesPanel.css';

export const KEYFRAMES_GRAPH_HEIGHT = 150;
/** Graph plus toolbar; the view zone reserves exactly this. */
export const KEYFRAMES_PANEL_HEIGHT = KEYFRAMES_GRAPH_HEIGHT + 34;

const NO_POINTS: KeyframeView[] = [];

export interface KeyframesPanelProps {
    /** Every lane's keyframes. */
    lanes: KeyframeView[][];
    /** The edited lane. */
    lane: number;
    selected: number | null;
    grid: number;
    pen: PenSettings;
    onPen: (pen: PenSettings) => void;
    onDraw: (position: number, volts: number, phase: ChangePhase) => void;
    /** The last keyframe curves across the loop into the first. */
    wrap: boolean;
    onWrap: (wrap: boolean) => void;
    playhead: number | null;
    output: number | null;
    /** False when the call site cannot be edited: changes are live-only. */
    editable: boolean;
    notice: string | null;
    onSelect: (index: number | null) => void;
    onLane: (lane: number) => void;
    onGrid: (division: number) => void;
    onMove: (index: number, move: KeyframeMove, phase: ChangePhase) => void;
    onAdd: (position: number, value: number) => void;
    onRemove: (index: number) => void;
    onCurve: (index: number, curve: Curve, phase: ChangePhase) => void;
    onSplit: (index: number) => void;
}

export function KeyframesPanelView(
    props: KeyframesPanelProps,
): React.ReactElement {
    const { lanes, lane, selected, onRemove, onSelect } = props;
    const rootRef = useRef<HTMLDivElement>(null);
    const wrapRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const width = useElementWidth(wrapRef);
    const [hovered, setHovered] = useState<number | null>(null);
    const [activeHandle, setActiveHandle] = useState<string | null>(null);
    const [help, setHelp] = useState(false);
    const points = lanes[lane] ?? NO_POINTS;

    const geometry: KeyframesGeometry | null = useMemo(
        () => (width > 0 ? makeGeometry(width, KEYFRAMES_GRAPH_HEIGHT) : null),
        [width],
    );
    const handles = useMemo(
        () =>
            geometry && !props.pen.on
                ? curveHandles(geometry, points, props.wrap)
                : [],
        [geometry, points, props.wrap, props.pen.on],
    );

    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas || !geometry) {
            return;
        }
        fitCanvas(canvas, geometry.width, geometry.height);
        drawKeyframes(
            canvas,
            geometry,
            {
                activeHandle,
                grid: props.grid,
                handles,
                hovered,
                lane,
                lanes,
                output: props.output,
                playhead: props.playhead,
                selected,
                wrap: props.wrap,
            },
            readKeyframesColors(),
        );
    }, [
        activeHandle,
        geometry,
        handles,
        hovered,
        lane,
        lanes,
        props.grid,
        props.output,
        props.playhead,
        props.wrap,
        selected,
    ]);

    const gestures = useKeyframesGestures({
        canvasRef,
        geometry,
        grid: props.grid,
        handles,
        onAdd: props.onAdd,
        onDraw: props.onDraw,
        pen: props.pen.on,
        wrap: props.wrap,
        onCurve: props.onCurve,
        onMove: props.onMove,
        onRemove,
        onSelect,
        points,
        rootRef,
        setActiveHandle,
        setHovered,
    });

    const handleKeyDown = (e: React.KeyboardEvent) => {
        if (e.key === '?') {
            e.preventDefault();
            e.stopPropagation();
            setHelp(!help);
        } else if (e.key === 'Escape' && help) {
            e.stopPropagation();
            setHelp(false);
        } else if (
            (e.key === 'Delete' || e.key === 'Backspace') &&
            selected !== null
        ) {
            e.preventDefault();
            e.stopPropagation();
            onRemove(selected);
        } else if (e.key === 'Escape' && selected !== null) {
            e.stopPropagation();
            onSelect(null);
        }
    };

    return (
        <div
            className="inline-panel keyframes-panel"
            ref={rootRef}
            tabIndex={-1}
            onKeyDown={handleKeyDown}
        >
            <div className="inline-panel-graph keyframes-graph" ref={wrapRef}>
                <canvas
                    ref={canvasRef}
                    className={
                        !props.pen.on &&
                        (hovered !== null || activeHandle !== null)
                            ? 'inline-panel-canvas keyframes-canvas keyframes-canvas-point'
                            : 'inline-panel-canvas keyframes-canvas'
                    }
                    style={{ height: KEYFRAMES_GRAPH_HEIGHT }}
                    onPointerDown={gestures.onPointerDown}
                    onPointerMove={gestures.onPointerMove}
                    onPointerUp={gestures.onPointerUp}
                    onPointerCancel={gestures.onPointerCancel}
                    onPointerLeave={() => {
                        setHovered(null);
                        setActiveHandle(null);
                    }}
                    onDoubleClick={gestures.onDoubleClick}
                />
                {help && (
                    <div
                        className="keyframes-help"
                        role="dialog"
                        aria-label="Keyframe editor shortcuts"
                        onClick={() => setHelp(false)}
                    >
                        <dl>
                            {KEYFRAMES_SHORTCUTS.map(({ action, keys }) => (
                                <React.Fragment key={keys}>
                                    <dt>{keys}</dt>
                                    <dd>{action}</dd>
                                </React.Fragment>
                            ))}
                        </dl>
                    </div>
                )}
                <PanelBadges notice={props.notice} editable={props.editable} />
            </div>
            <KeyframesToolbar
                editable={props.editable}
                grid={props.grid}
                pen={props.pen}
                onPen={props.onPen}
                help={help}
                onHelp={setHelp}
                lane={lane}
                laneCount={lanes.length}
                points={points}
                selected={selected}
                onCurve={props.onCurve}
                onGrid={props.onGrid}
                wrap={props.wrap}
                onWrap={props.onWrap}
                onLane={props.onLane}
                onRemove={onRemove}
                onSplit={props.onSplit}
            />
        </div>
    );
}
