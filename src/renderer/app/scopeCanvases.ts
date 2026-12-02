import type {
    ScopeActiveMode,
    ScopeBufferKey,
    ScopeStats,
} from '@modular/core';
import type {
    PianorollDef,
    PianorollLiveState,
} from '../../shared/dsl/pianorollTypes';
import type { TransportSnapshot } from '../../shared/ipcTypes';
import type { ScopeTriggerEditValue } from '../dsl/scopeSourceEdit';
import electronAPI from '../electronAPI';
import type { ScopeView } from '../types/editor';
import {
    drawOscilloscope,
    readScopeColors,
    scopeBufferKeyToString,
} from './oscilloscope';
import { drawPianoroll, readRollColors } from './pianoroll/drawPianoroll';
import { chromeOf } from './pianoroll/pianorollChrome';
import { patternFrame, signalFrame } from './pianoroll/pianorollFrame';
import { type ScopeRangeFitInput, computeAutoRange } from './scopeAutoRange';
import {
    type ScopeGroupBar,
    type ScopeTimebaseChoice,
    type ScopeTimebaseLiteral,
    scopeChromeOf,
    scopeGroupBarOf,
} from './scopeChrome';

/** One poll of the engine's scope buffers, by buffer key. */
export type ScopeFrames = Map<
    string,
    { key: ScopeBufferKey; data: Float32Array; stats: ScopeStats }
>;

/**
 * The editor's scope canvases, drawn outside React from each poll of the
 * engine. A canvas names its lanes and range in its data attributes.
 */
export class ScopeCanvases {
    private readonly canvases = new Map<string, HTMLCanvasElement>();
    /** The piano rolls among the views, by canvas key. */
    private pianorolls = new Map<string, PianorollDef>();
    /** Each roll's last drawing, so a roll redraws when resized while frozen. */
    private readonly lastDrawn = new Map<string, () => void>();
    /** Active vertical range per `.scope()` view, shared across all split panes. */
    private readonly activeRanges = new Map<string, [number, number]>();
    /** Views whose initial default range (e.g. [0, 5] for Gate/Trig) has been settled. */
    private readonly syncedDefaultRange = new Set<string>();
    /** Latest buffer keys seen for each canvas, used for timebase/trigger IPC actions. */
    private readonly lastBufferKeys = new Map<string, ScopeBufferKey[]>();
    /** Latest observed signal extremes per view so one-shot Range Fit snaps immediately. */
    private readonly lastRangeInputs = new Map<string, ScopeRangeFitInput>();
    /** Per-view trigger mode (`roll`, `trig`, or `single`). */
    private readonly triggerModes = new Map<
        string,
        'roll' | 'trig' | 'single'
    >();
    /** Per-view trigger threshold in volts (defaults to 0). */
    private readonly triggerThresholds = new Map<string, number>();
    /** Per-view live dragged trigger threshold override so canvas line tracks the cursor with zero lag. */
    private readonly triggerThresholdOverrides = new Map<string, number>();
    /** Per-view active master trigger laneKey (null when independent triggers). */
    private readonly activeTriggerSource = new Map<string, string | null>();
    /** Most recent scope frame snapshot, replayed synchronously on resize or zone rebuild to prevent flicker. */
    private lastFrames: ScopeFrames | null = null;
    /** Coalesces on-demand scope fetches triggered by UI controls while paused. */
    private refreshInFlight = false;
    private refreshQueued = false;

    /** Take the running patch's views, so its piano roll canvases draw notes. */
    setViews(views: ScopeView[]): void {
        this.pianorolls = new Map(
            views.flatMap((view) =>
                view.pianoroll ? [[view.key, view.pianoroll] as const] : [],
            ),
        );
    }

    /**
     * Draw the piano rolls: a pattern's at the clock's position, a signal's
     * from what its `_pianoroll` last published, as is a traced pattern's
     * trace.
     */
    drawPianorolls(
        transport: TransportSnapshot,
        moduleStates: Record<string, unknown> | null,
    ): void {
        if (this.pianorolls.size === 0) {
            return;
        }
        const colors = readRollColors();
        for (const [key, def] of this.pianorolls) {
            const canvas = this.canvases.get(key);
            if (!canvas) {
                continue;
            }
            // An untraced pattern roll's module is its `$cycle`, which
            // publishes nothing a roll reads.
            const recorded = def.kind === 'signal' || def.trace;
            const live = (
                recorded ? moduleStates?.[def.moduleId] : undefined
            ) as PianorollLiveState | undefined;
            let frame;
            if (def.kind === 'pattern') {
                frame = patternFrame(
                    def,
                    transport.bar + transport.barPhase,
                    live,
                );
            } else {
                if (!live) {
                    continue;
                }
                frame = signalFrame(def, live);
            }
            const options = {
                beatsPerBar: transport.timeSigNumerator,
                color: def.color,
                colors,
            };
            const shown = frame;
            const draw = () => {
                chromeOf(canvas)?.update(shown);
                drawPianoroll(canvas, shown, options);
            };
            draw();
            this.lastDrawn.set(key, draw);
        }
    }

    private viewKeyOf(key: string, canvas: HTMLCanvasElement): string {
        return canvas.dataset.scopeViewKey || key;
    }

    private paneLaneKey(canvas: HTMLCanvasElement): string | null {
        const str = canvas.dataset.scopeLaneKeys;
        if (!str) {
            return null;
        }
        const parsed = JSON.parse(str) as string[];
        return parsed.length === 1 ? parsed[0] : null;
    }

    private siblingCanvases(
        viewKey: string,
    ): Array<[string, HTMLCanvasElement]> {
        const siblings: Array<[string, HTMLCanvasElement]> = [];
        for (const [k, c] of this.canvases.entries()) {
            if (this.viewKeyOf(k, c) === viewKey) {
                siblings.push([k, c]);
            }
        }
        return siblings;
    }

    private groupBufferKeys(viewKey: string): ScopeBufferKey[] {
        const out: ScopeBufferKey[] = [];
        for (const [k] of this.siblingCanvases(viewKey)) {
            const keys = this.lastBufferKeys.get(k);
            if (keys) {
                out.push(...keys);
            }
        }
        return out;
    }

    private groupBarOfView(viewKey: string): ScopeGroupBar | undefined {
        for (const [, c] of this.siblingCanvases(viewKey)) {
            const bar = scopeGroupBarOf(c);
            if (bar) {
                return bar;
            }
        }
        return undefined;
    }

    private syncTriggerRoles(viewKey: string): void {
        const masterLaneKey = this.activeTriggerSource.get(viewKey) ?? null;
        this.groupBarOfView(viewKey)?.setTriggerSource(masterLaneKey);
        for (const [, c] of this.siblingCanvases(viewKey)) {
            const chrome = scopeChromeOf(c);
            if (!chrome) {
                continue;
            }
            if (!masterLaneKey) {
                chrome.setTriggerRole('self');
            } else {
                const laneKey = this.paneLaneKey(c);
                chrome.setTriggerRole(
                    laneKey === masterLaneKey ? 'source' : 'follower',
                );
            }
        }
    }

    readonly register = (key: string, canvas: HTMLCanvasElement): void => {
        this.canvases.set(key, canvas);
        const rollChrome = chromeOf(canvas);
        if (rollChrome) {
            rollChrome.onResize = () =>
                requestAnimationFrame(() => this.lastDrawn.get(key)?.());
        }
        const scopeChrome = scopeChromeOf(canvas);
        if (scopeChrome) {
            const viewKey = this.viewKeyOf(key, canvas);
            const initialSrc = canvas.dataset.scopeInitialTriggerSource || null;
            if (!this.activeTriggerSource.has(viewKey)) {
                this.activeTriggerSource.set(viewKey, initialSrc);
            }
            if (!this.triggerModes.has(viewKey)) {
                const raw = canvas.dataset.scopeInitialTriggerMode;
                this.triggerModes.set(
                    viewKey,
                    raw === 'trig' || raw === 'single' ? raw : 'roll',
                );
            }
            if (!this.triggerThresholds.has(viewKey)) {
                const rawThresh = parseFloat(
                    canvas.dataset.scopeInitialTriggerThreshold ?? '',
                );
                this.triggerThresholds.set(
                    viewKey,
                    Number.isFinite(rawThresh) ? rawThresh : 0,
                );
            }
            if (!this.activeRanges.has(viewKey)) {
                const min = parseFloat(canvas.dataset.scopeRangeMin || '-5');
                const max = parseFloat(canvas.dataset.scopeRangeMax || '5');
                this.activeRanges.set(viewKey, [min, max]);
            }
            if (canvas.dataset.scopeRangeExplicit === 'true') {
                this.syncedDefaultRange.add(viewKey);
            }

            scopeChrome.onToggleTriggerMode = () =>
                this.toggleTriggerMode(viewKey);
            scopeChrome.onToggleSingleMode = () =>
                this.toggleSingleMode(viewKey);
            scopeChrome.onRearmSingle = () => this.rearmSingle(viewKey);
            scopeChrome.onDragTriggerThreshold = (volts) =>
                this.setTriggerThreshold(viewKey, volts);
            scopeChrome.onCommitTriggerThreshold = (volts) =>
                this.commitTriggerThreshold(viewKey, volts);
            scopeChrome.onAutoScale = () => this.autoScale(viewKey);
            scopeChrome.onSelectTimebase = (value, choice) =>
                this.selectTimebase(viewKey, value, choice);
            scopeChrome.onSelectRange = (range) =>
                this.selectRange(viewKey, range);
            scopeChrome.onResize = () => {
                this.lastDrawn.get(key)?.();
            };

            const groupBar = scopeGroupBarOf(canvas);
            if (groupBar) {
                groupBar.onAutoScale = () => this.autoScale(viewKey);
                groupBar.onSelectTimebase = (value, choice) =>
                    this.selectTimebase(viewKey, value, choice);
                groupBar.onSelectRange = (range) =>
                    this.selectRange(viewKey, range);
                groupBar.onToggleSingleMode = () =>
                    this.toggleSingleMode(viewKey);
                groupBar.onRearmSingle = () => this.rearmSingle(viewKey);
                groupBar.onSelectTriggerSource = (laneKey) =>
                    this.applyTriggerSource(viewKey, laneKey);
            }
            this.syncTriggerRoles(viewKey);
            if (this.lastFrames) {
                const laneKeysStr = canvas.dataset.scopeLaneKeys;
                if (laneKeysStr) {
                    const laneKeys = JSON.parse(laneKeysStr) as string[];
                    if (laneKeys.some((lk) => this.lastFrames!.has(lk))) {
                        this.draw(this.lastFrames);
                    }
                }
            }
        }
    };

    readonly unregister = (key: string): void => {
        const canvas = this.canvases.get(key);
        const viewKey = canvas ? this.viewKeyOf(key, canvas) : key;
        this.canvases.delete(key);
        this.lastDrawn.delete(key);
        this.lastBufferKeys.delete(key);
        if (this.siblingCanvases(viewKey).length === 0) {
            this.activeRanges.delete(viewKey);
            this.syncedDefaultRange.delete(viewKey);
            this.lastRangeInputs.delete(viewKey);
            this.triggerModes.delete(viewKey);
            this.triggerThresholds.delete(viewKey);
            this.triggerThresholdOverrides.delete(viewKey);
            this.activeTriggerSource.delete(viewKey);
        }
    };

    private writeTrigger(viewKey: string, value: ScopeTriggerEditValue): void {
        const groupBar = this.groupBarOfView(viewKey);
        if (groupBar?.onWriteTrigger) {
            groupBar.onWriteTrigger(value);
            return;
        }
        for (const [, c] of this.siblingCanvases(viewKey)) {
            const chrome = scopeChromeOf(c);
            if (chrome?.onWriteTrigger) {
                chrome.onWriteTrigger(value);
                break;
            }
        }
    }

    private currentTriggerThreshold(viewKey: string): number {
        return (
            this.triggerThresholdOverrides.get(viewKey) ??
            this.triggerThresholds.get(viewKey) ??
            0
        );
    }

    /** Fetch one snapshot from the engine so UI controls redraw even when paused. */
    private refreshScopesFromEngine(): void {
        if (this.refreshInFlight) {
            this.refreshQueued = true;
            return;
        }
        this.refreshInFlight = true;
        void electronAPI.synthesizer
            .getScopes()
            .then((scopeData) => {
                if (scopeData.length === 0) {
                    return;
                }
                const frames: ScopeFrames = new Map();
                for (const [bufferKey, data, stats] of scopeData) {
                    frames.set(scopeBufferKeyToString(bufferKey), {
                        data,
                        key: bufferKey,
                        stats,
                    });
                }
                this.draw(frames);
            })
            .finally(() => {
                this.refreshInFlight = false;
                if (this.refreshQueued) {
                    this.refreshQueued = false;
                    this.refreshScopesFromEngine();
                }
            });
    }

    private setTriggerThreshold(viewKey: string, volts: number): void {
        this.triggerThresholds.set(viewKey, volts);
        this.triggerThresholdOverrides.set(viewKey, volts);
        const bufferKeys = this.groupBufferKeys(viewKey);
        if (bufferKeys.length > 0) {
            void electronAPI.synthesizer
                .setScopeTriggerThreshold(bufferKeys, volts)
                .then(() => this.refreshScopesFromEngine());
        }
        if (this.lastFrames) {
            this.draw(this.lastFrames);
        }
    }

    private commitTriggerThreshold(viewKey: string, volts: number): void {
        this.triggerThresholds.set(viewKey, volts);
        const mode = this.triggerModes.get(viewKey) ?? 'trig';
        this.writeTrigger(
            viewKey,
            mode === 'single' ? ['single', volts] : volts,
        );
    }

    private toggleTriggerMode(viewKey: string): void {
        const current = this.triggerModes.get(viewKey) ?? 'roll';
        const nextMode = current === 'roll' ? 'trig' : 'roll';
        this.triggerModes.set(viewKey, nextMode);
        const bufferKeys = this.groupBufferKeys(viewKey);
        if (bufferKeys.length > 0) {
            void electronAPI.synthesizer
                .setScopeTriggerMode(bufferKeys, nextMode)
                .then(() => this.refreshScopesFromEngine());
        }
        if (nextMode === 'roll') {
            this.writeTrigger(viewKey, false);
        } else {
            const thresh = this.currentTriggerThreshold(viewKey);
            this.writeTrigger(viewKey, Math.abs(thresh) < 1e-6 ? true : thresh);
        }
    }

    private toggleSingleMode(viewKey: string): void {
        const current = this.triggerModes.get(viewKey) ?? 'roll';
        const nextMode = current === 'single' ? 'trig' : 'single';
        this.triggerModes.set(viewKey, nextMode);
        const bufferKeys = this.groupBufferKeys(viewKey);
        if (bufferKeys.length > 0) {
            void electronAPI.synthesizer
                .setScopeTriggerMode(bufferKeys, nextMode)
                .then(() => this.refreshScopesFromEngine());
        }
        const thresh = this.currentTriggerThreshold(viewKey);
        if (nextMode === 'single') {
            this.writeTrigger(
                viewKey,
                Math.abs(thresh) < 1e-6 ? 'single' : ['single', thresh],
            );
        } else {
            this.writeTrigger(viewKey, Math.abs(thresh) < 1e-6 ? true : thresh);
        }
    }

    private rearmSingle(viewKey: string): void {
        const bufferKeys = this.groupBufferKeys(viewKey);
        if (bufferKeys.length > 0) {
            void electronAPI.synthesizer
                .setScopeTriggerMode(bufferKeys, 'arm')
                .then(() => this.refreshScopesFromEngine());
        }
    }

    private selectRange(viewKey: string, range: [number, number]): void {
        this.activeRanges.set(viewKey, range);
        this.syncedDefaultRange.add(viewKey);
        this.groupBarOfView(viewKey)?.setRange(range);
        for (const [, c] of this.siblingCanvases(viewKey)) {
            scopeChromeOf(c)?.setRange(range);
        }
        if (this.lastFrames) {
            this.draw(this.lastFrames);
        }
    }

    private autoScale(viewKey: string): void {
        const bufferKeys = this.groupBufferKeys(viewKey);
        type AutoFitDecision = {
            timebase: ScopeTimebaseLiteral | null;
            trigger: ScopeTriggerEditValue | null;
            rangeMin: number | null;
            rangeMax: number | null;
        };
        const fitTimebase =
            bufferKeys.length > 0
                ? electronAPI.synthesizer
                      .autoFitScopeTimebase(bufferKeys)
                      .then((result): AutoFitDecision => {
                          let timebase: ScopeTimebaseLiteral | null = null;
                          let value: string | null = null;
                          if (
                              result.division === 'beat' ||
                              result.division === 'bar'
                          ) {
                              value = `div:${result.division}`;
                              timebase = result.division;
                          } else if (
                              result.ms !== undefined &&
                              Number.isFinite(result.ms) &&
                              result.ms > 0
                          ) {
                              const ms = Math.max(1, Math.round(result.ms));
                              value = `ms:${ms}`;
                              timebase = ms;
                          }
                          if (value !== null) {
                              this.groupBarOfView(viewKey)?.setTimebaseValue(
                                  value,
                              );
                              for (const [, c] of this.siblingCanvases(
                                  viewKey,
                              )) {
                                  scopeChromeOf(c)?.setTimebaseValue(value);
                              }
                          }

                          let trigger: ScopeTriggerEditValue | null = null;
                          if (result.triggerMode === 'trig') {
                              const thresh =
                                  result.triggerThreshold !== undefined &&
                                  Number.isFinite(result.triggerThreshold)
                                      ? Math.round(
                                            result.triggerThreshold * 100,
                                        ) / 100
                                      : 0;
                              this.triggerModes.set(viewKey, 'trig');
                              this.triggerThresholds.set(viewKey, thresh);
                              this.triggerThresholdOverrides.delete(viewKey);
                              trigger = Math.abs(thresh) < 1e-6 ? true : thresh;
                          } else if (result.triggerMode === 'roll') {
                              this.triggerModes.set(viewKey, 'roll');
                              this.triggerThresholdOverrides.delete(viewKey);
                              trigger = false;
                          }
                          const rangeMin =
                              result.rangeMin !== undefined &&
                              Number.isFinite(result.rangeMin)
                                  ? result.rangeMin
                                  : null;
                          const rangeMax =
                              result.rangeMax !== undefined &&
                              Number.isFinite(result.rangeMax)
                                  ? result.rangeMax
                                  : null;
                          return { rangeMax, rangeMin, timebase, trigger };
                      })
                : Promise.resolve<AutoFitDecision>({
                      rangeMax: null,
                      rangeMin: null,
                      timebase: null,
                      trigger: null,
                  });

        void fitTimebase.then(
            async ({ timebase: tbLiteral, trigger, rangeMin, rangeMax }) => {
                // Pull a fresh snapshot at the newly fitted timebase & trigger mode
                // (also works while paused) so the canvas redraws immediately.
                const scopeData = await electronAPI.synthesizer.getScopes();
                if (scopeData.length > 0) {
                    const frames: ScopeFrames = new Map();
                    for (const [bufferKey, data, stats] of scopeData) {
                        frames.set(scopeBufferKeyToString(bufferKey), {
                            data,
                            key: bufferKey,
                            stats,
                        });
                    }
                    this.draw(frames);
                }
                const input = this.lastRangeInputs.get(viewKey);
                const rangeInput =
                    rangeMin !== null && rangeMax !== null
                        ? {
                              bounds: input?.bounds ?? null,
                              isGateOrTrig: input?.isGateOrTrig ?? false,
                              max: rangeMax,
                              min: rangeMin,
                          }
                        : input;
                const nextRange = rangeInput
                    ? computeAutoRange(rangeInput)
                    : null;
                if (nextRange) {
                    this.selectRange(viewKey, nextRange);
                }
                if (
                    tbLiteral === null &&
                    nextRange === null &&
                    trigger === null
                ) {
                    return;
                }
                const groupBar = this.groupBarOfView(viewKey);
                if (groupBar?.onWriteAutoScale) {
                    groupBar.onWriteAutoScale(tbLiteral, nextRange, trigger);
                    return;
                }
                for (const [, c] of this.siblingCanvases(viewKey)) {
                    const chrome = scopeChromeOf(c);
                    if (chrome?.onWriteAutoScale) {
                        chrome.onWriteAutoScale(tbLiteral, nextRange, trigger);
                        return;
                    }
                }
            },
        );
    }

    private selectTimebase(
        viewKey: string,
        value: string,
        choice: ScopeTimebaseChoice,
    ): void {
        this.groupBarOfView(viewKey)?.setTimebaseValue(value);
        for (const [, c] of this.siblingCanvases(viewKey)) {
            scopeChromeOf(c)?.setTimebaseValue(value);
        }
        const bufferKeys = this.groupBufferKeys(viewKey);
        if (bufferKeys.length === 0) {
            return;
        }
        if (choice.kind === 'ms') {
            void electronAPI.synthesizer
                .setScopeTimebase(bufferKeys, choice.ms, undefined)
                .then(() => this.refreshScopesFromEngine());
        } else {
            void electronAPI.synthesizer
                .setScopeTimebase(bufferKeys, undefined, choice.division)
                .then(() => this.refreshScopesFromEngine());
        }
    }

    private applyTriggerSource(viewKey: string, laneKey: string | null): void {
        this.activeTriggerSource.set(viewKey, laneKey);
        this.syncTriggerRoles(viewKey);

        const groupKeys = this.groupBufferKeys(viewKey);
        let masterKey: ScopeBufferKey | undefined = undefined;
        if (laneKey) {
            for (const [paneKey, c] of this.siblingCanvases(viewKey)) {
                if (this.paneLaneKey(c) === laneKey) {
                    masterKey = this.lastBufferKeys.get(paneKey)?.[0];
                    break;
                }
            }
        }
        if (groupKeys.length > 0) {
            const ensureTrig =
                laneKey && (this.triggerModes.get(viewKey) ?? 'roll') === 'roll'
                    ? (() => {
                          this.triggerModes.set(viewKey, 'trig');
                          return electronAPI.synthesizer.setScopeTriggerMode(
                              groupKeys,
                              'trig',
                          );
                      })()
                    : Promise.resolve();
            void ensureTrig
                .then(() =>
                    electronAPI.synthesizer.setScopeTriggerSource(
                        groupKeys,
                        masterKey,
                    ),
                )
                .then(() => this.refreshScopesFromEngine());
        }
    }

    draw(frames: ScopeFrames): void {
        this.lastFrames = frames;
        const colors = readScopeColors();

        type PaneSnapshot = {
            scopeKey: string;
            viewKey: string;
            canvas: HTMLCanvasElement;
            lanes: Float32Array[];
            readOffset: number[];
            triggerOffset: number[];
            displaySamples: number[];
            validStart: number[];
            validEnd: number[];
            activeMode: ScopeActiveMode[];
            envelopeMin: (Float32Array | undefined)[];
            envelopeMax: (Float32Array | undefined)[];
            msPerFrames: number[];
            detectedHzs: number[];
            chordName: string | null;
            timebaseLabel: string | null;
            triggerLevel: number | null;
            min: number;
            max: number;
        };

        type GroupRangeAgg = {
            baseRange: [number, number];
            min: number;
            max: number;
            allBounded: boolean;
            boundsLo: number;
            boundsHi: number;
            allGateOrTrig: boolean;
        };

        const snapshots: PaneSnapshot[] = [];
        const groupAggs = new Map<string, GroupRangeAgg>();

        // Pass 1: collect each pane's frame data and aggregate vertical bounds per view.
        for (const [scopeKey, canvas] of this.canvases.entries()) {
            const laneKeysStr = canvas.dataset.scopeLaneKeys;
            if (!laneKeysStr) {
                continue;
            }
            const viewKey = this.viewKeyOf(scopeKey, canvas);
            const lanes: Float32Array[] = [];
            const bufferKeys: ScopeBufferKey[] = [];
            const readOffset: number[] = [];
            const triggerOffset: number[] = [];
            const displaySamples: number[] = [];
            const validStart: number[] = [];
            const validEnd: number[] = [];
            const activeMode: ScopeActiveMode[] = [];
            const envelopeMin: (Float32Array | undefined)[] = [];
            const envelopeMax: (Float32Array | undefined)[] = [];
            const msPerFrames: number[] = [];
            const detectedHzs: number[] = [];
            let chordName: string | null = null;
            let timebaseLabel: string | null = null;
            let triggerLevel: number | null = null;
            let min = Infinity;
            let max = -Infinity;
            let allBounded = true;
            let boundsLo = Infinity;
            let boundsHi = -Infinity;
            let allGateOrTrig = true;

            for (const laneKey of JSON.parse(laneKeysStr) as string[]) {
                const entry = frames.get(laneKey);
                if (!entry) {
                    continue;
                }
                const { key, data, stats } = entry;
                bufferKeys.push(key);
                lanes.push(data);
                readOffset.push(stats.readOffset);
                triggerOffset.push(stats.triggerOffset);
                const disp = stats.displaySamples ?? 1024;
                displaySamples.push(disp);
                validStart.push(stats.validStart ?? 0);
                validEnd.push(stats.validEnd ?? disp);
                activeMode.push(stats.activeMode ?? 'roll');
                envelopeMin.push(stats.envelopeMin);
                envelopeMax.push(stats.envelopeMax);
                msPerFrames.push(stats.msPerFrame ?? 0);
                if (stats.timebaseLabel && !timebaseLabel) {
                    timebaseLabel = stats.timebaseLabel;
                }
                if (stats.triggerLevel !== undefined && triggerLevel === null) {
                    triggerLevel = stats.triggerLevel;
                }
                if (stats.detectedHz !== undefined && stats.detectedHz > 0) {
                    detectedHzs.push(stats.detectedHz);
                }
                if (stats.chordName && !chordName) {
                    chordName = stats.chordName;
                }
                if (stats.min < min) {
                    min = stats.min;
                }
                if (stats.max > max) {
                    max = stats.max;
                }
                if (stats.bounds) {
                    boundsLo = Math.min(boundsLo, stats.bounds[0]);
                    boundsHi = Math.max(boundsHi, stats.bounds[1]);
                } else {
                    allBounded = false;
                }
                if (
                    stats.outputType !== 'gate' &&
                    stats.outputType !== 'trig'
                ) {
                    allGateOrTrig = false;
                }
            }

            if (lanes.length === 0) {
                continue;
            }

            this.lastBufferKeys.set(scopeKey, bufferKeys);

            const baseRange: [number, number] = [
                parseFloat(canvas.dataset.scopeRangeMin || '-5'),
                parseFloat(canvas.dataset.scopeRangeMax || '5'),
            ];
            let agg = groupAggs.get(viewKey);
            if (!agg) {
                agg = {
                    allBounded: true,
                    allGateOrTrig: true,
                    baseRange,
                    boundsHi: -Infinity,
                    boundsLo: Infinity,
                    max: -Infinity,
                    min: Infinity,
                };
                groupAggs.set(viewKey, agg);
            }
            if (min < agg.min) {
                agg.min = min;
            }
            if (max > agg.max) {
                agg.max = max;
            }
            if (!allBounded) {
                agg.allBounded = false;
            } else {
                agg.boundsLo = Math.min(agg.boundsLo, boundsLo);
                agg.boundsHi = Math.max(agg.boundsHi, boundsHi);
            }
            if (!allGateOrTrig) {
                agg.allGateOrTrig = false;
            }

            snapshots.push({
                activeMode,
                canvas,
                chordName,
                detectedHzs,
                displaySamples,
                envelopeMax,
                envelopeMin,
                lanes,
                max,
                min,
                msPerFrames,
                readOffset,
                scopeKey,
                timebaseLabel,
                triggerLevel,
                triggerOffset,
                validEnd,
                validStart,
                viewKey,
            });
        }

        // Settle steady vertical range per `.scope()` view (never auto-drifts).
        const sharedRanges = new Map<string, [number, number]>();
        for (const [viewKey, agg] of groupAggs.entries()) {
            const settledBounds: [number, number] | null =
                agg.allBounded &&
                Number.isFinite(agg.boundsLo) &&
                Number.isFinite(agg.boundsHi) &&
                agg.boundsHi > agg.boundsLo
                    ? [agg.boundsLo, agg.boundsHi]
                    : null;
            this.lastRangeInputs.set(viewKey, {
                bounds: settledBounds,
                isGateOrTrig: agg.allGateOrTrig,
                max: agg.max,
                min: agg.min,
            });

            if (!this.syncedDefaultRange.has(viewKey)) {
                this.syncedDefaultRange.add(viewKey);
                if (agg.allGateOrTrig) {
                    const gateDefault: [number, number] = [0, 5];
                    this.activeRanges.set(viewKey, gateDefault);
                    this.groupBarOfView(viewKey)?.syncRangeFromDefault(
                        gateDefault,
                    );
                    for (const [, c] of this.siblingCanvases(viewKey)) {
                        scopeChromeOf(c)?.syncRangeFromDefault(gateDefault);
                    }
                }
            }

            const range = this.activeRanges.get(viewKey) ?? agg.baseRange;
            sharedRanges.set(viewKey, range);
        }

        // Pass 2: draw every canvas with its view's shared range and per-pane stats.
        const updatedGroupBars = new Set<string>();
        for (const snap of snapshots) {
            const {
                activeMode,
                canvas,
                chordName,
                detectedHzs,
                displaySamples,
                envelopeMax,
                envelopeMin,
                lanes,
                max,
                min,
                msPerFrames,
                readOffset,
                timebaseLabel,
                triggerLevel,
                triggerOffset,
                validEnd,
                validStart,
                viewKey,
            } = snap;
            const range = sharedRanges.get(viewKey) ?? [-5, 5];

            // Align overlaid full-rate lanes onto one shared time window.
            const allFullRate = envelopeMin.every((e) => e === undefined);
            let effectiveMs = msPerFrames[0] ?? 0;
            if (lanes.length > 1 && allFullRate) {
                let maxDisp = 0;
                for (let i = 0; i < displaySamples.length; i++) {
                    if (displaySamples[i] > maxDisp) {
                        maxDisp = displaySamples[i];
                        effectiveMs = msPerFrames[i];
                    }
                }
                if (maxDisp > 0) {
                    for (let i = 0; i < displaySamples.length; i++) {
                        displaySamples[i] = maxDisp;
                    }
                }
            }

            // Show detected pitch when single-lane or when all overlaid lanes
            // agree within 2% (stereo / unison), avoiding a misleading single
            // note readout on polyphonic chords.
            let detectedHz: number | null = null;
            if (detectedHzs.length === 1 && lanes.length === 1) {
                detectedHz = detectedHzs[0];
            } else if (detectedHzs.length > 0) {
                const ref = detectedHzs[0];
                if (
                    detectedHzs.every(
                        (hz) => Math.abs(hz - ref) / Math.max(ref, 1e-6) < 0.02,
                    )
                ) {
                    detectedHz = ref;
                }
            }

            const overrideTrig = this.triggerThresholdOverrides.get(viewKey);
            const effectiveTriggerLevel =
                triggerLevel !== null && overrideTrig !== undefined
                    ? overrideTrig
                    : triggerLevel;

            const groupBar = scopeGroupBarOf(canvas);
            const scopeChrome = scopeChromeOf(canvas);
            if (scopeChrome) {
                scopeChrome.update({
                    activeMode: activeMode[0] ?? 'roll',
                    // Overlaid multi-lane scopes display the chord directly in
                    // their gutter; split scopes show each pane's own note and
                    // show the group chord in the shared top bar.
                    chordName: lanes.length > 1 ? chordName : null,
                    detectedHz,
                    max,
                    min,
                    msPerFrame: effectiveMs,
                    peakToPeak: max - min,
                    range,
                    timebaseLabel,
                    triggerLevel: effectiveTriggerLevel,
                });
            }
            if (!updatedGroupBars.has(viewKey)) {
                updatedGroupBars.add(viewKey);
                groupBar?.syncTimebaseFromStats(effectiveMs, timebaseLabel);
                groupBar?.setChordName(chordName);
                groupBar?.setActiveMode(activeMode[0] ?? 'roll');
            }

            const drawOptions = {
                colors,
                range,
                stats: {
                    activeMode,
                    displaySamples,
                    envelopeMax,
                    envelopeMin,
                    max,
                    min,
                    peakToPeak: max - min,
                    readOffset,
                    triggerLevel: effectiveTriggerLevel,
                    triggerOffset,
                    validEnd,
                    validStart,
                },
            };
            const drawNow = () => {
                drawOscilloscope(lanes, canvas, drawOptions);
            };
            this.lastDrawn.set(snap.scopeKey, drawNow);
            drawNow();
        }
    }
}
