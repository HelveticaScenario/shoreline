/**
 * Owns every inline EQ panel of the running patch: commits each patch run's
 * panels, routes the engine's live values and spectrum frames to them, and
 * renders them into their view zones. What the controls do lives in
 * `eqPanelOps`; how a change reaches the engine and the code lives in
 * `eqCodeWriter`.
 */
import React from 'react';
import type { editor } from 'monaco-editor';

import type { EqPanelDef } from '../../shared/dsl/eqPanelTypes';
import type { DSLExecuteResult } from '../../shared/ipcTypes';
import { scopeBufferKeyFromLane } from '../app/oscilloscope';
import { InlinePanelHost } from '../inlinePanel/InlinePanelHost';
import { EQ_PANEL_HEIGHT } from './EqPanel';
import { renderEqPanel } from './eqPanelRender';
import { cancelTimers } from '../inlinePanel/codeWriter';
import { previousModuleId } from '../inlinePanel/panelSetup';
import { flushCode } from './eqCodeWriter';
import { type EqSectionView, isPerLane, sectionLists } from './eqPanelModel';
import { addLane, removeLane, selectLane } from './eqLaneOps';
import {
    addSection,
    changeSection,
    editable,
    removeSection,
    replayChanges,
    revertSection,
} from './eqPanelOps';
import {
    type EqPanelContext,
    type LiveValues,
    NOTICES,
    type PanelRuntime,
    mergeLive,
    paramsAreModulated,
    shapeOf,
    shownLists,
} from './eqPanelRuntime';
import {
    type EqPanelSetup,
    createEqPanelSetup,
    disposeEqPanelSetup,
} from './eqPanelSetup';
import { SpectrumAnalyzer } from './eqSpectrum';

export interface EqPanelControllerDeps {
    setModuleParam: (
        moduleId: string,
        moduleType: string,
        params: unknown,
    ) => Promise<unknown>;
    getSampleRate: () => Promise<number>;
    getModuleStates: () => Promise<Record<string, unknown>>;
}

type ScopeFrames = Map<
    string,
    { data: Float32Array; stats: { readOffset: number } }
>;

export class EqPanelController
    extends InlinePanelHost<PanelRuntime, EqPanelSetup>
    implements EqPanelContext
{
    private readonly deps: EqPanelControllerDeps;
    private sampleRate = 48000;

    constructor(deps: EqPanelControllerDeps) {
        super(deps, { className: 'eq-view-zone', height: EQ_PANEL_HEIGHT });
        this.deps = deps;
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

    /** Build the panels of a submitted patch run, to commit when it applies. */
    stage(
        result: DSLExecuteResult,
        editorInstance: editor.IStandaloneCodeEditor | null,
    ): EqPanelSetup {
        return createEqPanelSetup(result, editorInstance, this.editSeq);
    }

    /** Make `setup` the live panel set (its patch run has applied). */
    commit(setup: EqPanelSetup): void {
        for (const panel of this.panels.values()) {
            flushCode(this, panel, true);
            cancelTimers(panel);
        }
        if (this.setup && this.setup !== setup) {
            disposeEqPanelSetup(this.setup);
        }
        this.setup = setup;

        const previous = new Map(
            [...this.panels.values()].map((p) => [p.def.moduleId, p]),
        );
        const next = new Map<string, PanelRuntime>();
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
                    ),
                ),
            });
            panel.modulated = paramsAreModulated(params);
            panel.pendingCode.clear();
            if (structureSince || (since.length > 0 && !sameShape)) {
                panel.notice = NOTICES.queued;
            } else if (since.length > 0) {
                replayChanges(this, panel, since);
            }
            panel.changeLog.clear();
            next.set(def.key, panel);
        });
        this.replacePanels(next, previous.values());

        void this.deps
            .getSampleRate()
            .then((rate) => {
                if (rate > 0 && rate !== this.sampleRate) {
                    this.sampleRate = rate;
                    this.renderAll();
                }
            })
            .catch(() => {});
        this.syncZones();
        this.updateLivePolling();
        this.renderAll();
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
            if (
                panel.spectrum.push(entry.data, entry.stats.readOffset, nowMs)
            ) {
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

    dispose(): void {
        for (const panel of this.panels.values()) {
            flushCode(this, panel, true);
            cancelTimers(panel);
        }
        this.disposeHost();
        disposeEqPanelSetup(this.setup);
        this.setup = null;
    }

    private newPanel(def: EqPanelDef): PanelRuntime {
        const frameListeners = new Set<() => void>();
        const panel: PanelRuntime = {
            callbacks: {
                onAdd: (freqHz, gainDb) =>
                    this.ifCurrent(panel, () =>
                        addSection(this, panel, freqHz, gainDb),
                    ),
                onAddLane: () =>
                    this.ifCurrent(panel, () => addLane(this, panel)),
                onChange: (index, change, phase, codeOnly) =>
                    this.ifCurrent(panel, () =>
                        changeSection(
                            this,
                            panel,
                            index,
                            change,
                            phase,
                            codeOnly,
                        ),
                    ),
                onLane: (list) =>
                    this.ifCurrent(panel, () => selectLane(this, panel, list)),
                onRemove: (index) =>
                    this.ifCurrent(panel, () =>
                        removeSection(this, panel, index),
                    ),
                onRemoveLane: (list) =>
                    this.ifCurrent(panel, () => removeLane(this, panel, list)),
                onRevert: (index, fields) =>
                    this.ifCurrent(panel, () =>
                        revertSection(this, panel, index, fields),
                    ),
                onSelect: (index) =>
                    this.ifCurrent(panel, () => {
                        panel.selected = index;
                        this.render(panel);
                    }),
                subscribeFrames: (cb) => {
                    frameListeners.add(cb);
                    return () => frameListeners.delete(cb);
                },
            },
            changeLog: new Map(),
            lane: 0,
            codeTimer: null,
            def,
            engineFrame: null,
            frameListeners,
            ghosts: new Map(),
            index: 0,
            lastCodeWrite: 0,
            live: null,
            modulated: false,
            notice: null,
            params: { input: 0, sections: [] },
            pendingCode: new Map(),
            selected: null,
            spectrum: new SpectrumAnalyzer(),
            spectrumKeys: [],
            structureSeq: 0,
            zone: null,
        };
        return panel;
    }

    render(panel: PanelRuntime): void {
        renderEqPanel(panel, {
            editable: editable(this, panel),
            sampleRate: this.sampleRate,
        });
    }
}
