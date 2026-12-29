/**
 * Owns every inline keyframe editor of the running patch: commits each patch
 * run's panels, routes the engine's live playhead and values to them, and
 * renders them into their view zones. What the controls do lives in
 * `keyframesPanelOps`.
 */
import React from 'react';

import type { KeyframesPanelDef } from '../../shared/dsl/keyframesPanelTypes';
import { editable } from '../inlinePanel/codeWriter';
import {
    InlinePanelHost,
    type InlinePanelHostDeps,
} from '../inlinePanel/InlinePanelHost';
import type { PanelSetup } from '../inlinePanel/panelSetup';
import type { BlockPicture } from '../performance/inlineBlocks';
import { keyframesPicture } from './keyframesPicture';
import { KEYFRAMES_PANEL_HEIGHT, KeyframesPanelView } from './KeyframesPanel';
import { keyframesWriter } from './keyframesCodeWriter';
import {
    type KeyframesLive,
    type KeyframeView,
    decodeKeyframes,
    laneCount,
    viewLane,
    viewLanes,
    wraps,
} from './keyframesModel';
import {
    addKeyframe,
    drawStroke,
    moveKeyframe,
    removeKeyframe,
    selectLane,
    setCurve,
    setWrap,
    splitKeyframe,
} from './keyframesPanelOps';
import {
    type KeyframesPanel,
    emptyKeyframesPanel,
} from './keyframesPanelRuntime';

export class KeyframesPanelController extends InlinePanelHost<KeyframesPanel> {
    private playing = false;

    constructor(deps: InlinePanelHostDeps) {
        super(deps, {
            defsOf: (result) => result.keyframesPanels,
            listKey: 'keyframes',
            writer: keyframesWriter,
            zone: {
                className: 'keyframes-view-zone',
                height: KEYFRAMES_PANEL_HEIGHT,
            },
        });
    }

    protected onModuleStates(states: Record<string, unknown>): void {
        for (const panel of this.panels.values()) {
            const live = (
                states[panel.def.moduleId] as
                    { keyframesLive?: KeyframesLive } | undefined
            )?.keyframesLive;
            // A run starts the engine's slot blank until its next callback.
            if (live && live.playhead.length > 0) {
                panel.live = live;
                this.render(panel);
            }
        }
    }

    /** The playhead and cable values move only while the patch plays. */
    protected wantsLive(): boolean {
        return this.playing;
    }

    protected override sanitizeRemoteParams(
        nextParams: Record<string, unknown>,
    ): Record<string, unknown> | null {
        if (!Array.isArray(nextParams.keyframes)) {
            return null;
        }
        const out: Record<string, unknown> = {
            keyframes: nextParams.keyframes,
        };
        if (typeof nextParams.wrap === 'boolean') {
            out.wrap = nextParams.wrap;
        }
        return out;
    }

    protected override onRemoteParamsApplied(panel: KeyframesPanel): void {
        const lanes = laneCount(decodeKeyframes(panel.params), panel.live);
        if (panel.lane >= lanes) {
            panel.lane = 0;
        }
        if (
            panel.selected !== null &&
            panel.selected >= panel.params.keyframes.length
        ) {
            panel.selected = null;
        }
        panel.pendingCode.clear();
        panel.stroke = null;
    }

    /** Poll while playing; a stopped patch shows no playhead. */
    setPlaying(playing: boolean): void {
        if (playing === this.playing) {
            return;
        }
        this.playing = playing;
        if (!playing) {
            for (const panel of this.panels.values()) {
                panel.live = null;
            }
            this.renderAll();
        }
        this.updateLivePolling();
    }

    /** Make `setup` the live panel set (its patch run has applied). */
    commit(setup: PanelSetup<KeyframesPanel>): void {
        void this.commitPanels(setup, (panel, def, index, params) => {
            const lanes = laneCount(decodeKeyframes(params), null);
            Object.assign(panel, {
                def,
                index,
                lane: panel.lane < lanes ? panel.lane : 0,
                notice: null,
                params,
                selected:
                    panel.selected !== null &&
                    panel.selected < params.keyframes.length
                        ? panel.selected
                        : null,
            });
            panel.pendingCode.clear();
            panel.stroke = null;
        });
    }

    /** Live panel state, for tests. */
    snapshot(): {
        key: string;
        lane: number;
        keyframes: KeyframeView[];
        playhead: number | null;
        visible: boolean;
    }[] {
        return [...this.panels.values()].map((p) => ({
            key: p.def.key,
            keyframes: viewLane(p.params, p.lane, p.live),
            lane: p.lane,
            playhead: p.live?.playhead[p.lane] ?? null,
            visible: p.zone !== null,
        }));
    }

    protected newPanel(def: KeyframesPanelDef): KeyframesPanel {
        const panel: KeyframesPanel = emptyKeyframesPanel(def, {
            onAdd: (position, value) =>
                this.ifCurrent(panel, () =>
                    addKeyframe(this, panel, position, value),
                ),
            onCurve: (index, curve, phase) =>
                this.ifCurrent(panel, () =>
                    setCurve(this, panel, index, curve, phase),
                ),
            onDraw: (position, volts, phase) =>
                this.ifCurrent(panel, () =>
                    drawStroke(this, panel, position, volts, phase),
                ),
            onPen: (pen) => this.show(panel, { pen }),
            onWrap: (wrap) =>
                this.ifCurrent(panel, () => setWrap(this, panel, wrap)),
            onGrid: (grid) => this.show(panel, { grid }),
            onLane: (lane) =>
                this.ifCurrent(panel, () => selectLane(this, panel, lane)),
            onMove: (index, move, phase) =>
                this.ifCurrent(panel, () =>
                    moveKeyframe(this, panel, index, move, phase),
                ),
            onRemove: (index) =>
                this.ifCurrent(panel, () => removeKeyframe(this, panel, index)),
            onSelect: (selected) => this.show(panel, { selected }),
            onSplit: (index) =>
                this.ifCurrent(panel, () => splitKeyframe(this, panel, index)),
        });
        return panel;
    }

    protected picture(panel: KeyframesPanel): BlockPicture {
        return keyframesPicture(panel);
    }

    protected renderZone(panel: KeyframesPanel): void {
        if (!panel.zone) {
            return;
        }
        panel.zone.root.render(
            <KeyframesPanelView
                editable={editable(this, panel)}
                grid={panel.grid}
                pen={panel.pen}
                wrap={wraps(panel.params)}
                lane={panel.lane}
                lanes={viewLanes(panel.params, panel.live)}
                notice={panel.notice}
                output={panel.live?.value[panel.lane] ?? null}
                playhead={panel.live?.playhead[panel.lane] ?? null}
                selected={panel.selected}
                {...panel.callbacks}
            />,
        );
    }
}
