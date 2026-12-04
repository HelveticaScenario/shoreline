import React, { useEffect, useEffectEvent, useMemo, useState } from 'react';

import {
    drawEq,
    type EqDrawState,
    type EqScratch,
    makeScratch,
} from './eqCanvas';
import { readEqColors } from './eqCanvasLayers';
import { type EqGeometry, makeGeometry } from './eqGeometry';
import { fitCanvas } from '../inlinePanel/canvas';
import { PanelBadges } from '../inlinePanel/PanelBadges';
import { handleSelectionKeys } from '../inlinePanel/selectionKeys';
import { usePanelGraph } from '../inlinePanel/usePanelGraph';
import type { EqSectionView } from './eqPanelModel';
import type { PanelCallbacks } from './eqPanelRuntime';
import { EqToolbar } from './EqToolbar';
import { useEqGraphGestures } from './useEqGraphGestures';
import type { SpectrumAnalyzer } from './eqSpectrum';
import '../inlinePanel/InlinePanel.css';
import './EqPanel.css';

export const EQ_GRAPH_HEIGHT = 170;
/** Graph plus toolbar; the view zone reserves exactly this. */
export const EQ_PANEL_HEIGHT = EQ_GRAPH_HEIGHT + 34;

export interface EqPanelProps extends PanelCallbacks {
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
    fitCanvas(canvas, scene.geometry.width, scene.geometry.height);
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

    const { canvasRef, hovered, rootRef, setHovered, width, wrapRef } =
        usePanelGraph();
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
        paint(canvasRef.current, scene);
    }, [canvasRef, scene]);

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

    const handleKeyDown = (e: React.KeyboardEvent) =>
        handleSelectionKeys(e, selected, { onRemove, onSelect });

    return (
        <div
            className="inline-panel eq-panel"
            ref={rootRef}
            tabIndex={-1}
            onKeyDown={handleKeyDown}
        >
            <div className="inline-panel-graph eq-panel-graph" ref={wrapRef}>
                <canvas
                    ref={canvasRef}
                    className={
                        overHandle
                            ? 'inline-panel-canvas eq-canvas eq-canvas-handle'
                            : hovered !== null
                              ? 'inline-panel-canvas eq-canvas eq-canvas-node'
                              : 'inline-panel-canvas eq-canvas'
                    }
                    style={{ height: EQ_GRAPH_HEIGHT }}
                    {...gestures}
                    onPointerLeave={() => {
                        setHovered(null);
                        setOverHandle(false);
                    }}
                />
                <PanelBadges notice={notice} editable={editable} />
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
