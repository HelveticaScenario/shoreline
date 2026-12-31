/**
 * Owns every inline EQ panel of the running patch: commits each patch run's
 * panels, routes the engine's live values and spectrum frames to them, and
 * renders them into their view zones. What the controls do lives in
 * `eqPanelOps`; how a change reaches the engine and the code lives in
 * `eqCodeWriter`.
 */
import React from 'react';

import type { EqPanelDef } from '../../shared/dsl/eqPanelTypes';
import { type ScopeFrames, scopeBufferKeyFromLane } from '../app/scopeFrames';
import {
    InlinePanelHost,
    type InlinePanelHostDeps,
} from '../inlinePanel/InlinePanelHost';
import type { PanelSetup } from '../inlinePanel/panelSetup';
import { EQ_PANEL_HEIGHT } from './EqPanel';
import type { BlockPicture } from '../performance/inlineBlocks';
import { eqPicture } from './eqPicture';
import { renderEqPanel } from './eqPanelRender';
import { editable } from '../inlinePanel/codeWriter';
import { eqWriter } from './eqCodeWriter';
import { type EqSectionView, isPerLane, sectionLists } from './eqPanelModel';
import { addLane, removeLane, selectLane } from './eqLaneOps';
import {
    addSection,
    changeSection,
    removeSection,
    revertSection,
} from './eqPanelOps';
import {
    type LiveValues,
    type PanelRuntime,
    emptyEqPanel,
    ghostsAfterCommit,
    mergeLive,
    paramsAreModulated,
    shownLists,
} from './eqPanelRuntime';

interface EqPanelControllerDeps extends InlinePanelHostDeps {
    getSampleRate: () => Promise<number>;
}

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

    protected override sanitizeRemoteParams(
        nextParams: Record<string, unknown>,
    ): Record<string, unknown> | null {
        const { sections } = nextParams;
        if (!Array.isArray(sections)) {
            return null;
        }
        const isSectionObj = (s: unknown): boolean =>
            typeof s === 'object' && s !== null && !Array.isArray(s);
        const valid =
            sections.length === 0 ||
            sections.every(isSectionObj) ||
            sections.every(
                (lane) => Array.isArray(lane) && lane.every(isSectionObj),
            );
        return valid ? { sections } : null;
    }

    protected override onRemoteParamsApplied(panel: PanelRuntime): void {
        const lists = sectionLists(panel.params);
        const nextLane = panel.lane < lists.length ? panel.lane : 0;
        if (nextLane !== panel.lane) {
            panel.lane = nextLane;
            panel.spectrum.reset();
        }
        const activeCount = lists[panel.lane]?.length ?? 0;
        if (panel.selected !== null && panel.selected >= activeCount) {
            panel.selected = null;
        }
        panel.live = null;
        panel.pendingCode.clear();
        panel.ghosts.clear();
        panel.modulated = paramsAreModulated(panel.params);
        this.updateLivePolling();
    }

    /** Make `setup` the live panel set (its patch run has applied). */
    commit(setup: PanelSetup<PanelRuntime>): void {
        void this.commitPanels(setup, (panel, def, index, params) => {
            const lists = sectionLists(params);
            const lane = panel.lane < lists.length ? panel.lane : 0;
            Object.assign(panel, {
                lane,
                def,
                ghosts: ghostsAfterCommit(panel.ghosts, panel.params, params),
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
            if (!this.isShown(panel)) {
                continue;
            }
            const entry = frames.get(panel.spectrumKeys[panel.lane] ?? '');
            if (!entry) {
                continue;
            }
            panel.spectrum.sampleRate = this.sampleRate;
            if (panel.spectrum.push(entry.data, entry.stats.writtenSamples)) {
                panel.spectrum.compute(nowMs);
                this.blocksChanged();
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
        this.blocksChanged();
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

    protected picture(panel: PanelRuntime): BlockPicture {
        return eqPicture(panel, this.sampleRate);
    }

    protected renderZone(panel: PanelRuntime): void {
        renderEqPanel(panel, {
            editable: editable(this, panel),
            sampleRate: this.sampleRate,
        });
    }
}
