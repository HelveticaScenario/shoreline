/**
 * Owns every inline keyframe editor of the running patch: commits each patch
 * run's panels, routes the engine's live playhead and values to them, and
 * renders them into their view zones. What the controls do lives in
 * `keyframesPanelOps`.
 */
import React from 'react';
import type { editor } from 'monaco-editor';

import type { KeyframesPanelDef } from '../../shared/dsl/keyframesPanelTypes';
import type { DSLExecuteResult } from '../../shared/ipcTypes';
import { cancelTimers } from '../inlinePanel/codeWriter';
import {
    InlinePanelHost,
    type InlinePanelHostDeps,
} from '../inlinePanel/InlinePanelHost';
import {
    anchorPanels,
    disposeAnchors,
    previousModuleId,
} from '../inlinePanel/panelSetup';
import { KEYFRAMES_PANEL_HEIGHT, KeyframesPanelView } from './KeyframesPanel';
import {
    type KeyframesLive,
    type KeyframeView,
    type RawKeyframesParams,
    decodeKeyframes,
    laneCount,
    viewLane,
    wraps,
} from './keyframesModel';
import {
    addKeyframe,
    drawStroke,
    editable,
    flushCode,
    moveKeyframe,
    removeKeyframe,
    selectLane,
    setCurve,
    setWrap,
    splitKeyframe,
} from './keyframesPanelOps';
import {
    type KeyframesPanel,
    type KeyframesPanelContext,
    type KeyframesPanelSetup,
    NOTICES,
} from './keyframesPanelRuntime';

/** Build the setup for a patch run, anchored in the editor's model. */
export function createKeyframesPanelSetup(
    result: DSLExecuteResult,
    editorInstance: editor.IStandaloneCodeEditor | null,
    stagedSeq: number,
): KeyframesPanelSetup {
    const defs = result.keyframesPanels ?? [];
    const params = new Map<string, RawKeyframesParams>();
    for (const m of result.appliedPatch?.modules ?? []) {
        if (defs.some((d) => d.moduleId === m.id)) {
            const p = structuredClone(m.params) as RawKeyframesParams;
            if (!Array.isArray(p.keyframes)) {
                p.keyframes = [];
            }
            params.set(m.id, p);
        }
    }
    return {
        defs,
        moduleIdRemap: result.moduleIdRemap ?? {},
        params,
        stagedSeq,
        ...anchorPanels(result, defs, editorInstance),
    };
}

export class KeyframesPanelController
    extends InlinePanelHost<KeyframesPanel, KeyframesPanelSetup>
    implements KeyframesPanelContext
{
    private playing = false;

    constructor(deps: InlinePanelHostDeps) {
        super(deps, {
            className: 'keyframes-view-zone',
            height: KEYFRAMES_PANEL_HEIGHT,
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

    /** Build the panels of a submitted patch run, to commit when it applies. */
    stage(
        result: DSLExecuteResult,
        editorInstance: editor.IStandaloneCodeEditor | null,
    ): KeyframesPanelSetup {
        return createKeyframesPanelSetup(result, editorInstance, this.editSeq);
    }

    /** Make `setup` the live panel set (its patch run has applied). */
    commit(setup: KeyframesPanelSetup): void {
        for (const panel of this.panels.values()) {
            flushCode(this, panel, true);
            cancelTimers(panel);
        }
        if (this.setup && this.setup !== setup) {
            disposeAnchors(this.setup);
        }
        this.setup = setup;

        const previous = new Map(
            [...this.panels.values()].map((p) => [p.def.moduleId, p]),
        );
        const next = new Map<string, KeyframesPanel>();
        setup.defs.forEach((def, index) => {
            const params = setup.params.get(def.moduleId);
            if (!params) {
                return;
            }
            const prevId = previousModuleId(setup, def.moduleId);
            const prev = prevId === null ? undefined : previous.get(prevId);
            if (prev) {
                previous.delete(prevId!);
            }
            const panel = prev ?? this.newPanel(def);
            const editedSince = panel.lastEditSeq > setup.stagedSeq;
            const lanes = laneCount(decodeKeyframes(params), null);
            Object.assign(panel, {
                def,
                index,
                lane: panel.lane < lanes ? panel.lane : 0,
                notice: editedSince ? NOTICES.queued : null,
                params,
                selected:
                    panel.selected !== null &&
                    panel.selected < params.keyframes.length
                        ? panel.selected
                        : null,
            });
            panel.pendingCode.clear();
            panel.stroke = null;
            next.set(def.key, panel);
        });
        this.replacePanels(next, previous.values());
        this.syncZones();
        this.updateLivePolling();
        this.renderAll();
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

    dispose(): void {
        for (const panel of this.panels.values()) {
            flushCode(this, panel, true);
            cancelTimers(panel);
        }
        this.disposeHost();
        disposeAnchors(this.setup);
        this.setup = null;
    }

    private newPanel(def: KeyframesPanelDef): KeyframesPanel {
        const panel: KeyframesPanel = {
            callbacks: {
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
                onPen: (pen) =>
                    this.ifCurrent(panel, () => {
                        panel.pen = pen;
                        this.render(panel);
                    }),
                onWrap: (wrap) =>
                    this.ifCurrent(panel, () => setWrap(this, panel, wrap)),
                onGrid: (division) =>
                    this.ifCurrent(panel, () => {
                        panel.grid = division;
                        this.render(panel);
                    }),
                onLane: (lane) =>
                    this.ifCurrent(panel, () => selectLane(this, panel, lane)),
                onMove: (index, move, phase) =>
                    this.ifCurrent(panel, () =>
                        moveKeyframe(this, panel, index, move, phase),
                    ),
                onRemove: (index) =>
                    this.ifCurrent(panel, () =>
                        removeKeyframe(this, panel, index),
                    ),
                onSelect: (index) =>
                    this.ifCurrent(panel, () => {
                        panel.selected = index;
                        this.render(panel);
                    }),
                onSplit: (index) =>
                    this.ifCurrent(panel, () =>
                        splitKeyframe(this, panel, index),
                    ),
            },
            codeTimer: null,
            def,
            engineFrame: null,
            grid: 16,
            index: 0,
            lane: 0,
            lastCodeWrite: 0,
            lastEditSeq: 0,
            live: null,
            notice: null,
            params: { keyframes: [] },
            pen: { mode: 'step', on: false },
            pendingCode: new Map(),
            selected: null,
            stroke: null,
            zone: null,
        };
        return panel;
    }

    render(panel: KeyframesPanel): void {
        if (!panel.zone) {
            return;
        }
        const keyframes = decodeKeyframes(panel.params);
        const lanes = laneCount(keyframes, panel.live);
        panel.zone.root.render(
            <KeyframesPanelView
                editable={editable(this, panel)}
                grid={panel.grid}
                pen={panel.pen}
                wrap={wraps(panel.params)}
                lane={panel.lane}
                lanes={Array.from({ length: lanes }, (_, l) =>
                    viewLane(panel.params, l, panel.live),
                )}
                notice={panel.notice}
                output={panel.live?.value[panel.lane] ?? null}
                playhead={panel.live?.playhead[panel.lane] ?? null}
                selected={panel.selected}
                {...panel.callbacks}
            />,
        );
    }
}
