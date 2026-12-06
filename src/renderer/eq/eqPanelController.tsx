/**
 * Owns every inline EQ panel of the running patch: commits each patch run's
 * panels, routes the engine's live values and spectrum frames to them, and
 * renders them into their view zones. What the controls do lives in
 * `eqPanelOps`; how a change reaches the engine and the code lives in
 * `eqCodeWriter`.
 */
import React from 'react';

import type { EqPanelDef } from '../../shared/dsl/eqPanelTypes';
import { scopeBufferKeyFromLane } from '../app/oscilloscope';
import {
    InlinePanelHost,
    type InlinePanelHostDeps,
} from '../inlinePanel/InlinePanelHost';
import type { PanelSetup } from '../inlinePanel/panelSetup';
import { EQ_PANEL_HEIGHT } from './EqPanel';
import { renderEqPanel } from './eqPanelRender';
import { editable } from '../inlinePanel/codeWriter';
import { eqWriter } from './eqCodeWriter';
import { type EqSectionView, isPerLane, sectionLists } from './eqPanelModel';
import { addLane, removeLane, selectLane } from './eqLaneOps';
import {
    addSection,
    changeSection,
    removeSection,
    replayChanges,
    revertSection,
} from './eqPanelOps';
import {
    type LiveValues,
    type PanelRuntime,
    emptyEqPanel,
    mergeLive,
    paramsAreModulated,
    shapeOf,
    shownLists,
} from './eqPanelRuntime';

interface EqPanelControllerDeps extends InlinePanelHostDeps {
    getSampleRate: () => Promise<number>;
}

type ScopeFrames = Map<
    string,
    { data: Float32Array; stats: { writtenSamples: number } }
>;

export class EqPanelController extends InlinePanelHost<PanelRuntime> {
    private sampleRate = 48000;

    constructor(private readonly deps: EqPanelControllerDeps) {
        super(deps, {
            defsOf: (result) => result.eqPanels,
            listKey: 'sections',
            writer: eqWriter,
            zone: { className: 'eq-view-zone', height: EQ_PANEL_HEIGHT },
        });
    }

    protected onModuleStates(states: Record<string, unknown>): void {
        for (const panel of this.panels.values()) {
            const live = mergeLive(
                panel,
                (
                    states[panel.def.moduleId] as
                        { eqLive?: LiveValues } | undefined
                )?.eqLive ?? null,
            );
            if (live || panel.live) {
                panel.live = live;
                this.render(panel);
            }
        }
    }

    /** Signal-driven section params are drawn at the engine's values. */
    protected wantsLive(panel: PanelRuntime): boolean {
        return panel.modulated;
    }

    /** Make `setup` the live panel set (its patch run has applied). */
    commit(setup: PanelSetup<PanelRuntime>): void {
        this.commitPanels(setup, (panel, def, index, params) => {
            const lists = sectionLists(params);
            const lane = panel.lane < lists.length ? panel.lane : 0;
            const sameShape = shapeOf(panel.params) === shapeOf(params);
            const since = [...panel.changeLog.values()].filter(
                (c) => c.seq > setup.stagedSeq,
            );
            const structureSince = panel.structureSeq > setup.stagedSeq;
            Object.assign(panel, {
                lane,
                def,
                ghosts: new Map(),
                index,
                notice: null,
                params,
                selected:
                    panel.selected !== null &&
                    lane === panel.lane &&
                    panel.selected < lists[lane].length
                        ? panel.selected
                        : null,
                spectrumKeys: def.spectrum.lanes.map((spectrumLane) =>
                    scopeBufferKeyFromLane(
                        {
                            lane: spectrumLane,
                            moduleId: def.spectrum.moduleId,
                            portName: def.spectrum.portName,
                        },
                        def.spectrum.msPerFrame,
                        undefined,
                        undefined,
                        undefined,
                        true,
                    ),
                ),
            });
            panel.modulated = paramsAreModulated(params);
            panel.pendingCode.clear();
            if (structureSince || (since.length > 0 && !sameShape)) {
                panel.notice = eqWriter.notices.queued;
            } else if (since.length > 0) {
                replayChanges(this, panel, since);
            }
            panel.changeLog.clear();
        });

        void this.deps
            .getSampleRate()
            .then((rate) => {
                if (rate > 0 && rate !== this.sampleRate) {
                    this.sampleRate = rate;
                    for (const panel of this.panels.values()) {
                        panel.spectrum.sampleRate = rate;
                        panel.spectrum.reset();
                    }
                    this.renderAll();
                }
            })
            .catch(() => {});
    }

    /** Feed one scope poll to the panels' spectra. */
    onScopeFrames(frames: ScopeFrames, nowMs: number): void {
        for (const panel of this.panels.values()) {
            if (!panel.zone) {
                continue;
            }
            const entry = frames.get(panel.spectrumKeys[panel.lane] ?? '');
            if (!entry) {
                continue;
            }
            panel.spectrum.sampleRate = this.sampleRate;
            if (panel.spectrum.push(entry.data, entry.stats.writtenSamples)) {
                panel.spectrum.compute(nowMs);
                for (const cb of panel.frameListeners) {
                    cb();
                }
            }
        }
    }

    /** Audio stopped: clear the spectra. */
    onStopped(): void {
        for (const panel of this.panels.values()) {
            panel.spectrum.reset();
            for (const cb of panel.frameListeners) {
                cb();
            }
        }
    }

    /** Live panel state, for tests. */
    snapshot(): {
        key: string;
        lists: EqSectionView[][];
        perLane: boolean;
        visible: boolean;
    }[] {
        return [...this.panels.values()].map((p) => ({
            key: p.def.key,
            lists: shownLists(p),
            perLane: isPerLane(p.params),
            visible: p.zone !== null,
        }));
    }

    protected newPanel(def: EqPanelDef): PanelRuntime {
        const panel: PanelRuntime = emptyEqPanel(def, {
            onAdd: (freqHz, gainDb) =>
                this.ifCurrent(panel, () =>
                    addSection(this, panel, freqHz, gainDb),
                ),
            onAddLane: () => this.ifCurrent(panel, () => addLane(this, panel)),
            onChange: (index, change, phase, codeOnly) =>
                this.ifCurrent(panel, () =>
                    changeSection(this, panel, index, change, phase, codeOnly),
                ),
            onLane: (list) =>
                this.ifCurrent(panel, () => selectLane(this, panel, list)),
            onRemove: (index) =>
                this.ifCurrent(panel, () => removeSection(this, panel, index)),
            onRemoveLane: (list) =>
                this.ifCurrent(panel, () => removeLane(this, panel, list)),
            onRevert: (index, fields) =>
                this.ifCurrent(panel, () =>
                    revertSection(this, panel, index, fields),
                ),
            onSelect: (selected) => this.show(panel, { selected }),
            subscribeFrames: (cb) => {
                panel.frameListeners.add(cb);
                return () => panel.frameListeners.delete(cb);
            },
        });
        return panel;
    }

    render(panel: PanelRuntime): void {
        renderEqPanel(panel, {
            editable: editable(this, panel),
            sampleRate: this.sampleRate,
        });
    }
}
