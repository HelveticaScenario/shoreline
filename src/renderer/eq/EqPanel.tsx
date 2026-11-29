import React, {
    useEffect,
    useEffectEvent,
    useMemo,
    useRef,
    useState,
} from 'react';

import {
    drawEq,
    type EqDrawState,
    type EqScratch,
    makeScratch,
} from './eqCanvas';
import { readEqColors } from './eqCanvasLayers';
import { type EqGeometry, makeGeometry } from './eqGeometry';
import type { ChangePhase } from '../inlinePanel/gestures';
import type { EqSectionChange, EqSectionView } from './eqPanelModel';
import { EqToolbar } from './EqToolbar';
import { useEqGraphGestures } from './useEqGraphGestures';
import type { SpectrumAnalyzer } from './eqSpectrum';
import './EqPanel.css';

export const EQ_GRAPH_HEIGHT = 170;
/** Graph plus toolbar; the view zone reserves exactly this. */
export const EQ_PANEL_HEIGHT = EQ_GRAPH_HEIGHT + 34;

export interface EqPanelProps {
    /** The edited list's sections. */
    sections: EqSectionView[];
    /** Every lane's list in the per-lane form, else null. */
    laneLists: EqSectionView[][] | null;
    /** Index of the edited list in `laneLists`. */
    lane: number;
    /** Code-side section values diverging from the audio, index-aligned. */
    ghosts: (EqSectionView | null)[];
    selected: number | null;
    adaptiveQ: boolean;
    sampleRate: number;
    /** False when the call site cannot be edited: changes are live-only. */
    editable: boolean;
    /** Shown when the code can no longer be updated from the panel. */
    notice: string | null;
    spectrum: SpectrumAnalyzer;
    /** Calls back after each new spectrum frame; returns an unsubscribe. */
    subscribeFrames: (cb: () => void) => () => void;
    onSelect: (index: number | null) => void;
    onLane: (list: number) => void;
    /** A gesture step (`move`) or its end (`commit`, flushes the code). */
    onChange: (
        index: number,
        change: EqSectionChange,
        phase: ChangePhase,
        codeOnly: boolean,
    ) => void;
    onAdd: (freqHz: number, gainDb: number) => void;
    onRemove: (index: number) => void;
    /** Add a lane list copying the edited one (splits the shared form). */
    onAddLane: () => void;
    onRemoveLane: (list: number) => void;
    /** Write the audio's values over a section's code-only edits (`fields`,
     *  or all when null). */
    onRevert: (index: number, fields: (keyof EqSectionChange)[] | null) => void;
}

/**
 * Everything one drawing of the graph reads. The panel memoizes it, so a
 * new scene is the one reason to draw outside a spectrum frame.
 */
interface EqScene {
    geometry: EqGeometry;
    scratch: EqScratch;
    state: EqDrawState;
}

/** Draws `scene`, first fitting the canvas's backing store to it. */
function paint(canvas: HTMLCanvasElement | null, scene: EqScene | null): void {
    if (!canvas || !scene) {
        return;
    }
    const dpr = window.devicePixelRatio || 1;
    const width = Math.max(1, Math.floor(scene.geometry.width * dpr));
    const height = Math.floor(scene.geometry.height * dpr);
    // Assigning a canvas dimension clears it, even to the value it holds.
    if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
    }
    drawEq(canvas, scene.geometry, scene.scratch, scene.state, readEqColors());
}

export function EqPanel(props: EqPanelProps): React.ReactElement {
    const {
        sections,
        laneLists,
        lane,
        ghosts,
        selected,
        adaptiveQ,
        sampleRate,
        editable,
        notice,
        spectrum,
        subscribeFrames,
        onSelect,
        onLane,
        onChange,
        onAdd,
        onRemove,
        onAddLane,
        onRemoveLane,
        onRevert,
    } = props;

    const rootRef = useRef<HTMLDivElement>(null);
    const wrapRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const [width, setWidth] = useState(0);
    const [hovered, setHovered] = useState<number | null>(null);
    const [overHandle, setOverHandle] = useState(false);

    const geometry: EqGeometry | null =
        width > 0 ? makeGeometry(width, EQ_GRAPH_HEIGHT, sampleRate) : null;
    const scratch = geometry && makeScratch(geometry);
    const scene = useMemo(
        (): EqScene | null =>
            geometry &&
            scratch && {
                geometry,
                scratch,
                state: {
                    adaptiveQ,
                    background: laneLists?.filter((_, i) => i !== lane) ?? [],
                    hovered,
                    sampleRate,
                    sections: sections.map((view, i) => ({
                        ghost: ghosts[i] ?? null,
                        view,
                    })),
                    selected,
                    spectrum,
                },
            },
        [
            adaptiveQ,
            geometry,
            ghosts,
            hovered,
            lane,
            laneLists,
            sampleRate,
            scratch,
            sections,
            selected,
            spectrum,
        ],
    );

    useEffect(() => {
        const wrap = wrapRef.current;
        if (!wrap) {
            return;
        }
        const observer = new ResizeObserver(() => {
            setWidth(Math.floor(wrap.clientWidth));
        });
        observer.observe(wrap);
        return () => observer.disconnect();
    }, []);

    useEffect(() => {
        paint(canvasRef.current, scene);
    }, [scene]);

    const paintFrame = useEffectEvent(() => paint(canvasRef.current, scene));
    useEffect(() => subscribeFrames(() => paintFrame()), [subscribeFrames]);

    const gestures = useEqGraphGestures({
        canvasRef,
        editable,
        geometry,
        ghosts,
        hovered,
        onAdd,
        onChange,
        onRevert,
        onSelect,
        rootRef,
        sections,
        selected,
        setHovered,
        setOverHandle,
    });

    const handleKeyDown = (e: React.KeyboardEvent) => {
        if (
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
            className="eq-panel"
            ref={rootRef}
            tabIndex={-1}
            onKeyDown={handleKeyDown}
        >
            <div className="eq-panel-graph" ref={wrapRef}>
                <canvas
                    ref={canvasRef}
                    className={
                        overHandle
                            ? 'eq-canvas eq-canvas-handle'
                            : hovered !== null
                              ? 'eq-canvas eq-canvas-node'
                              : 'eq-canvas'
                    }
                    style={{ height: EQ_GRAPH_HEIGHT }}
                    onPointerDown={gestures.onPointerDown}
                    onPointerMove={gestures.onPointerMove}
                    onPointerUp={gestures.onPointerUp}
                    onPointerCancel={gestures.onPointerCancel}
                    onPointerLeave={() => {
                        setHovered(null);
                        setOverHandle(false);
                    }}
                    onDoubleClick={gestures.onDoubleClick}
                    onContextMenu={gestures.onContextMenu}
                />
                <div className="eq-panel-badges">
                    {notice && (
                        <span className="eq-badge eq-badge-warn">{notice}</span>
                    )}
                    {!editable && (
                        <span
                            className="eq-badge"
                            title="This call runs several times (a loop or helper), so the panel cannot write one set of values into the code"
                        >
                            live only
                        </span>
                    )}
                </div>
            </div>
            <EqToolbar
                lane={lane}
                laneLists={laneLists}
                editable={editable}
                ghosts={ghosts}
                sections={sections}
                selected={selected}
                onAdd={onAdd}
                onAddLane={onAddLane}
                onChange={onChange}
                onLane={onLane}
                onRemove={onRemove}
                onRemoveLane={onRemoveLane}
                onRevert={onRevert}
                onSelect={onSelect}
            />
        </div>
    );
}
