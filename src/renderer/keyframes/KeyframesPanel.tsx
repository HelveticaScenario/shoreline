import React, { useEffect, useMemo, useState } from 'react';

import { CommandKeyChips } from '../components/KeyChips';
import { fitCanvas } from '../inlinePanel/canvas';
import { PanelBadges } from '../inlinePanel/PanelBadges';
import { selectionCommands } from '../inlinePanel/selectionCommands';
import { usePanelGraph } from '../inlinePanel/usePanelGraph';
import { useSurfaceCommands } from '../keybindings/surfaceCommands';
import {
    type KeyframesGeometry,
    drawKeyframes,
    makeGeometry,
    readKeyframesColors,
} from './keyframesCanvas';
import { curveHandles } from './keyframesHandles';
import type { KeyframeView } from './keyframesModel';
import type {
    KeyframesPanelCallbacks,
    PenSettings,
} from './keyframesPanelRuntime';
import { KeyframesToolbar } from './KeyframesToolbar';
import { KEYFRAMES_SHORTCUTS } from './keyframesShortcuts';
import { useKeyframesGestures } from './useKeyframesGestures';
import '../inlinePanel/InlinePanel.css';
import './KeyframesPanel.css';

export const KEYFRAMES_GRAPH_HEIGHT = 150;
/** Graph plus toolbar; the view zone reserves exactly this. */
export const KEYFRAMES_PANEL_HEIGHT = KEYFRAMES_GRAPH_HEIGHT + 34;

const NO_POINTS: KeyframeView[] = [];

export interface KeyframesPanelProps extends KeyframesPanelCallbacks {
    /** Every lane's keyframes. */
    lanes: KeyframeView[][];
    /** The edited lane. */
    lane: number;
    selected: number | null;
    grid: number;
    pen: PenSettings;
    /** The last keyframe curves across the loop into the first. */
    wrap: boolean;
    playhead: number | null;
    output: number | null;
    /** False when the call site cannot be edited: changes are live-only. */
    editable: boolean;
    notice: string | null;
}

export function KeyframesPanelView(
    props: KeyframesPanelProps,
): React.ReactElement {
    const { lanes, lane, selected, onRemove, onSelect } = props;
    const { canvasRef, hovered, rootRef, setHovered, width, wrapRef } =
        usePanelGraph();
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
        canvasRef,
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

    const selection = selectionCommands(selected, { onRemove, onSelect });
    useSurfaceCommands(rootRef, {
        ...selection,
        'shoreline.liveUi.deselect': (args) => {
            if (!help) {
                return selection['shoreline.liveUi.deselect'](args);
            }
            setHelp(false);
            return true;
        },
        'shoreline.liveUi.toggleShortcuts': () => {
            setHelp(!help);
            return true;
        },
    });

    return (
        <div
            className="inline-panel keyframes-panel"
            ref={rootRef}
            tabIndex={-1}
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
                    {...gestures}
                    onPointerLeave={() => {
                        setHovered(null);
                        setActiveHandle(null);
                    }}
                />
                {help && (
                    <div
                        className="keyframes-help"
                        role="dialog"
                        aria-label="Keyframe editor shortcuts"
                        onClick={() => setHelp(false)}
                    >
                        <dl>
                            {KEYFRAMES_SHORTCUTS.map((shortcut) => (
                                <React.Fragment key={shortcut.action}>
                                    <dt>
                                        {'keys' in shortcut ? (
                                            shortcut.keys
                                        ) : (
                                            <CommandKeyChips
                                                command={shortcut.command}
                                            />
                                        )}
                                    </dt>
                                    <dd>{shortcut.action}</dd>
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
