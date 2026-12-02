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
    type ScopeConfigPatch,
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

/** Convert raw IPC tuples from `getScopes()` into a keyed `ScopeFrames` map. */
export function toScopeFrames(
    scopeData: ReadonlyArray<[ScopeBufferKey, Float32Array, ScopeStats]>,
): ScopeFrames {
    const frames: ScopeFrames = new Map();
    for (const [bufferKey, data, stats] of scopeData) {
        frames.set(scopeBufferKeyToString(bufferKey), {
            data,
            key: bufferKey,
            stats,
        });
    }
    return frames;
}

const ACTIVE_MODE_PRIORITY: Record<ScopeActiveMode, number> = {
    arm: 3,
    roll: 0,
    single: 4,
    trig: 2,
    wait: 1,
};

function mergeActiveMode(
    a: ScopeActiveMode,
    b: ScopeActiveMode,
): ScopeActiveMode {
    return ACTIVE_MODE_PRIORITY[b] > ACTIVE_MODE_PRIORITY[a] ? b : a;
}

function aggregateActiveModes(
    modes: readonly ScopeActiveMode[],
): ScopeActiveMode {
    let best: ScopeActiveMode = 'roll';
    for (const m of modes) {
        best = mergeActiveMode(best, m);
    }
    return best;
}

function choiceToTimebaseLiteral(
    choice: ScopeTimebaseChoice,
): ScopeTimebaseLiteral {
    return choice.kind === 'ms' ? choice.ms : choice.division;
}

interface PaneRecord {
    canvas: HTMLCanvasElement;
    viewKey: string;
    laneKeys: string[];
    baseRange: [number, number];
}

/**
 * The editor's scope canvases, drawn outside React from each poll of the
 * engine. A canvas names its lanes and range in its data attributes.
 */
export class ScopeCanvases {
    private readonly canvases = new Map<string, HTMLCanvasElement>();
    /** Parsed oscilloscope pane metadata (computed once at `register`). */
    private readonly panes = new Map<string, PaneRecord>();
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
    /** Latest observed signal extremes per view for fallback Auto range fitting. */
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
    /** Per-view generation counter to drop stale async `autoScale` completions after zone rebuild/dispose. */
    private readonly viewGenerations = new Map<string, number>();
    /** Most recent scope frame snapshot, replayed once after batched pane registration. */
    private lastFrames: ScopeFrames | null = null;
    private replayScheduled = false;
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

    private siblingPanes(viewKey: string): Array<[string, PaneRecord]> {
        const siblings: Array<[string, PaneRecord]> = [];
        for (const [k, rec] of this.panes.entries()) {
            if (rec.viewKey === viewKey) {
                siblings.push([k, rec]);
            }
        }
        return siblings;
    }

    private groupBufferKeys(viewKey: string): ScopeBufferKey[] {
        const out: ScopeBufferKey[] = [];
        for (const [k] of this.siblingPanes(viewKey)) {
            const keys = this.lastBufferKeys.get(k);
            if (keys) {
                out.push(...keys);
            }
        }
        return out;
    }

    private groupBarOfView(viewKey: string): ScopeGroupBar | undefined {
        for (const [, rec] of this.siblingPanes(viewKey)) {
            const bar = scopeGroupBarOf(rec.canvas);
            if (bar) {
                return bar;
            }
        }
        return undefined;
    }

    private writeConfig(viewKey: string, patch: ScopeConfigPatch): void {
        const groupBar = this.groupBarOfView(viewKey);
        if (groupBar?.onWriteConfig) {
            groupBar.onWriteConfig(patch);
            return;
        }
        for (const [, rec] of this.siblingPanes(viewKey)) {
            const chrome = scopeChromeOf(rec.canvas);
            if (chrome?.onWriteConfig) {
                chrome.onWriteConfig(patch);
                break;
            }
        }
    }

    private syncTriggerRoles(viewKey: string): void {
        const masterLaneKey = this.activeTriggerSource.get(viewKey) ?? null;
        this.groupBarOfView(viewKey)?.setTriggerSource(masterLaneKey);
        const siblings = this.siblingPanes(viewKey);
        for (const [, rec] of siblings) {
            const chrome = scopeChromeOf(rec.canvas);
            if (!chrome) {
                continue;
            }
            // Non-split (overlaid) scopes own all lanes in one canvas, so keep
            // the trigger handle visible and avoid mislabeling the sole badge as SYNC.
            if (
                !masterLaneKey ||
                siblings.length <= 1 ||
                rec.laneKeys.length !== 1
            ) {
                chrome.setTriggerRole('self');
            } else {
                chrome.setTriggerRole(
                    rec.laneKeys[0] === masterLaneKey ? 'source' : 'follower',
                );
            }
        }
    }

    private scheduleReplay(): void {
        if (this.replayScheduled || !this.lastFrames) {
            return;
        }
        this.replayScheduled = true;
        queueMicrotask(() => {
            this.replayScheduled = false;
            if (this.lastFrames && this.panes.size > 0) {
                this.draw(this.lastFrames);
            }
        });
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
            const viewKey = canvas.dataset.scopeViewKey || key;
            const laneKeys = canvas.dataset.scopeLaneKeys
                ? (JSON.parse(canvas.dataset.scopeLaneKeys) as string[])
                : [];
            const min = parseFloat(canvas.dataset.scopeRangeMin || '-5');
            const max = parseFloat(canvas.dataset.scopeRangeMax || '5');
            const baseRange: [number, number] = [
                Number.isFinite(min) ? min : -5,
                Number.isFinite(max) ? max : 5,
            ];
            this.panes.set(key, { baseRange, canvas, laneKeys, viewKey });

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
                this.activeRanges.set(viewKey, baseRange);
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
                this.selectRange(viewKey, range, true);
            scopeChrome.onResize = () => {
                this.lastDrawn.get(key)?.();
            };

            const groupBar = scopeGroupBarOf(canvas);
            if (groupBar) {
                groupBar.onAutoScale = () => this.autoScale(viewKey);
                groupBar.onSelectTimebase = (value, choice) =>
                    this.selectTimebase(viewKey, value, choice);
                groupBar.onSelectRange = (range) =>
                    this.selectRange(viewKey, range, true);
                groupBar.onToggleSingleMode = () =>
                    this.toggleSingleMode(viewKey);
                groupBar.onRearmSingle = () => this.rearmSingle(viewKey);
                groupBar.onSelectTriggerSource = (laneKey, spec) =>
                    this.applyTriggerSource(viewKey, laneKey, spec);
            }
            this.syncTriggerRoles(viewKey);
            if (
                this.lastFrames &&
                laneKeys.some((lk) => this.lastFrames!.has(lk))
            ) {
                this.scheduleReplay();
            }
        }
    };

    readonly unregister = (key: string): void => {
        const rec = this.panes.get(key);
        const viewKey = rec?.viewKey ?? key;
        this.canvases.delete(key);
        this.panes.delete(key);
        this.lastDrawn.delete(key);
        this.lastBufferKeys.delete(key);
        if (this.siblingPanes(viewKey).length === 0) {
            this.viewGenerations.set(
                viewKey,
                (this.viewGenerations.get(viewKey) ?? 0) + 1,
            );
            this.activeRanges.delete(viewKey);
            this.syncedDefaultRange.delete(viewKey);
            this.lastRangeInputs.delete(viewKey);
            this.triggerModes.delete(viewKey);
            this.triggerThresholds.delete(viewKey);
            this.triggerThresholdOverrides.delete(viewKey);
            this.activeTriggerSource.delete(viewKey);
        }
    };

    private currentTriggerThreshold(viewKey: string): number {
        return (
            this.triggerThresholdOverrides.get(viewKey) ??
            this.triggerThresholds.get(viewKey) ??
            0
        );
    }

    private triggerEditValue(
        mode: 'roll' | 'trig' | 'single',
        thresh: number,
    ): ScopeTriggerEditValue {
        if (mode === 'roll') {
            return false;
        }
        if (mode === 'single') {
            return Math.abs(thresh) < 1e-6 ? 'single' : ['single', thresh];
        }
        return Math.abs(thresh) < 1e-6 ? true : thresh;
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
                if (scopeData.length > 0) {
                    this.draw(toScopeFrames(scopeData));
                }
            })
            .catch(() => {})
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
                .then(() => this.refreshScopesFromEngine())
                .catch(() => {});
        }
        if (this.lastFrames) {
            this.draw(this.lastFrames);
        }
    }

    private commitTriggerThreshold(viewKey: string, volts: number): void {
        this.triggerThresholds.set(viewKey, volts);
        const bufferKeys = this.groupBufferKeys(viewKey);
        if (bufferKeys.length > 0) {
            void electronAPI.synthesizer
                .setScopeTriggerThreshold(bufferKeys, volts)
                .then(() => {
                    this.triggerThresholdOverrides.delete(viewKey);
                    this.refreshScopesFromEngine();
                })
                .catch(() => {
                    this.triggerThresholdOverrides.delete(viewKey);
                });
        } else {
            this.triggerThresholdOverrides.delete(viewKey);
        }
        const mode = this.triggerModes.get(viewKey) ?? 'trig';
        this.writeConfig(viewKey, {
            trigger: mode === 'single' ? ['single', volts] : volts,
        });
    }

    private toggleTriggerMode(viewKey: string): void {
        const current = this.triggerModes.get(viewKey) ?? 'roll';
        const nextMode = current === 'roll' ? 'trig' : 'roll';
        this.triggerModes.set(viewKey, nextMode);
        const bufferKeys = this.groupBufferKeys(viewKey);
        if (bufferKeys.length > 0) {
            void electronAPI.synthesizer
                .setScopeTriggerMode(bufferKeys, nextMode)
                .then(() => this.refreshScopesFromEngine())
                .catch(() => {});
        }
        this.writeConfig(viewKey, {
            trigger: this.triggerEditValue(
                nextMode,
                this.currentTriggerThreshold(viewKey),
            ),
        });
    }

    private toggleSingleMode(viewKey: string): void {
        const current = this.triggerModes.get(viewKey) ?? 'roll';
        const nextMode = current === 'single' ? 'trig' : 'single';
        this.triggerModes.set(viewKey, nextMode);
        const bufferKeys = this.groupBufferKeys(viewKey);
        if (bufferKeys.length > 0) {
            void electronAPI.synthesizer
                .setScopeTriggerMode(bufferKeys, nextMode)
                .then(() => this.refreshScopesFromEngine())
                .catch(() => {});
        }
        this.writeConfig(viewKey, {
            trigger: this.triggerEditValue(
                nextMode,
                this.currentTriggerThreshold(viewKey),
            ),
        });
    }

    private rearmSingle(viewKey: string): void {
        const bufferKeys = this.groupBufferKeys(viewKey);
        if (bufferKeys.length > 0) {
            void electronAPI.synthesizer
                .setScopeTriggerMode(bufferKeys, 'arm')
                .then(() => this.refreshScopesFromEngine())
                .catch(() => {});
        }
    }

    private selectRange(
        viewKey: string,
        range: [number, number],
        writeToSource = false,
    ): void {
        this.activeRanges.set(viewKey, range);
        this.syncedDefaultRange.add(viewKey);
        this.groupBarOfView(viewKey)?.setRange(range);
        for (const [, rec] of this.siblingPanes(viewKey)) {
            scopeChromeOf(rec.canvas)?.setRange(range);
        }
        if (this.lastFrames) {
            this.draw(this.lastFrames);
        }
        if (writeToSource) {
            this.writeConfig(viewKey, { range });
        }
    }

    private autoScale(viewKey: string): void {
        const gen = this.viewGenerations.get(viewKey) ?? 0;
        const isCurrent = () =>
            (this.viewGenerations.get(viewKey) ?? 0) === gen &&
            this.siblingPanes(viewKey).length > 0;
        const bufferKeys = this.groupBufferKeys(viewKey);
        if (bufferKeys.length === 0) {
            return;
        }

        void electronAPI.synthesizer
            .autoScaleScope(bufferKeys)
            .then(async (result) => {
                if (!isCurrent()) {
                    return;
                }
                let timebase: ScopeTimebaseLiteral | null = null;
                let tbValue: string | null = null;
                if (result.division === 'beat' || result.division === 'bar') {
                    tbValue = `div:${result.division}`;
                    timebase = result.division;
                } else if (
                    result.ms !== undefined &&
                    Number.isFinite(result.ms) &&
                    result.ms > 0
                ) {
                    const ms = Math.max(1, Math.round(result.ms));
                    tbValue = `ms:${ms}`;
                    timebase = ms;
                }
                if (tbValue !== null) {
                    this.groupBarOfView(viewKey)?.setTimebaseValue(tbValue);
                    for (const [, rec] of this.siblingPanes(viewKey)) {
                        scopeChromeOf(rec.canvas)?.setTimebaseValue(tbValue);
                    }
                }

                let trigger: ScopeTriggerEditValue | undefined;
                if (result.triggerMode === 'trig') {
                    const thresh =
                        result.triggerThreshold !== undefined &&
                        Number.isFinite(result.triggerThreshold)
                            ? Math.round(result.triggerThreshold * 100) / 100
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

                // Pull a fresh snapshot at the newly fitted timebase & trigger
                // mode (also works while paused) so the canvas redraws immediately.
                const scopeData = await electronAPI.synthesizer.getScopes();
                if (!isCurrent()) {
                    return;
                }
                if (scopeData.length > 0) {
                    this.draw(toScopeFrames(scopeData));
                }

                const fallbackInput = this.lastRangeInputs.get(viewKey);
                const rangeInput =
                    rangeMin !== null && rangeMax !== null
                        ? {
                              bounds: fallbackInput?.bounds ?? null,
                              isGateOrTrig:
                                  fallbackInput?.isGateOrTrig ?? false,
                              max: rangeMax,
                              min: rangeMin,
                          }
                        : fallbackInput;
                const nextRange = rangeInput
                    ? computeAutoRange(rangeInput)
                    : null;
                if (nextRange) {
                    this.selectRange(viewKey, nextRange, false);
                }

                const patch: ScopeConfigPatch = {};
                if (timebase !== null) {
                    patch.timebase = timebase;
                }
                if (nextRange !== null) {
                    patch.range = nextRange;
                }
                if (trigger !== undefined) {
                    patch.trigger = trigger;
                }
                if (
                    patch.timebase !== undefined ||
                    patch.range !== undefined ||
                    patch.trigger !== undefined
                ) {
                    this.writeConfig(viewKey, patch);
                }
            })
            .catch(() => {});
    }

    private selectTimebase(
        viewKey: string,
        value: string,
        choice: ScopeTimebaseChoice,
    ): void {
        this.groupBarOfView(viewKey)?.setTimebaseValue(value);
        for (const [, rec] of this.siblingPanes(viewKey)) {
            scopeChromeOf(rec.canvas)?.setTimebaseValue(value);
        }
        const bufferKeys = this.groupBufferKeys(viewKey);
        if (bufferKeys.length > 0) {
            const req =
                choice.kind === 'ms'
                    ? electronAPI.synthesizer.setScopeTimebase(
                          bufferKeys,
                          choice.ms,
                          undefined,
                      )
                    : electronAPI.synthesizer.setScopeTimebase(
                          bufferKeys,
                          undefined,
                          choice.division,
                      );
            void req.then(() => this.refreshScopesFromEngine()).catch(() => {});
        }
        this.writeConfig(viewKey, {
            timebase: choiceToTimebaseLiteral(choice),
        });
    }

    private applyTriggerSource(
        viewKey: string,
        laneKey: string | null,
        spec: string | null,
    ): void {
        this.activeTriggerSource.set(viewKey, laneKey);
        this.syncTriggerRoles(viewKey);

        const currentMode = this.triggerModes.get(viewKey) ?? 'roll';
        const groupKeys = this.groupBufferKeys(viewKey);
        let masterKey: ScopeBufferKey | undefined;
        if (laneKey) {
            for (const [paneKey, rec] of this.siblingPanes(viewKey)) {
                if (rec.laneKeys.length === 1 && rec.laneKeys[0] === laneKey) {
                    masterKey = this.lastBufferKeys.get(paneKey)?.[0];
                    break;
                }
            }
        }
        const switchingFromRoll = Boolean(laneKey) && currentMode === 'roll';
        if (switchingFromRoll) {
            this.triggerModes.set(viewKey, 'trig');
        }
        if (groupKeys.length > 0) {
            const ensureTrig = switchingFromRoll
                ? electronAPI.synthesizer.setScopeTriggerMode(groupKeys, 'trig')
                : Promise.resolve();
            void ensureTrig
                .then(() =>
                    electronAPI.synthesizer.setScopeTriggerSource(
                        groupKeys,
                        masterKey,
                    ),
                )
                .then(() => this.refreshScopesFromEngine())
                .catch(() => {});
        }

        // Keep source and engine aligned:
        // - Picking a trigger source while in ROLL switches to TRIG, so also
        //   clear any explicit `trigger: false` in code.
        // - Clearing triggerSource (`Per lane`) while triggered writes `trigger`
        //   explicitly so re-execution stays in TRIG/SINGLE rather than ROLL.
        const patch: ScopeConfigPatch = { triggerSource: spec };
        if (switchingFromRoll) {
            patch.trigger = this.triggerEditValue(
                'trig',
                this.currentTriggerThreshold(viewKey),
            );
        } else if (!laneKey && currentMode !== 'roll') {
            patch.trigger = this.triggerEditValue(
                currentMode,
                this.currentTriggerThreshold(viewKey),
            );
        }
        this.writeConfig(viewKey, patch);
    }

    draw(frames: ScopeFrames): void {
        this.lastFrames = frames;
        const colors = readScopeColors();

        type PaneSnapshot = {
            scopeKey: string;
            viewKey: string;
            canvas: HTMLCanvasElement;
            lanes: Float32Array[];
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

        type GroupAgg = {
            baseRange: [number, number];
            min: number;
            max: number;
            allBounded: boolean;
            boundsLo: number;
            boundsHi: number;
            allGateOrTrig: boolean;
            activeMode: ScopeActiveMode;
            triggerLevel: number | null;
            dragging: boolean;
        };

        const snapshots: PaneSnapshot[] = [];
        const groupAggs = new Map<string, GroupAgg>();

        // Pass 1: collect each pane's frame data and aggregate vertical bounds & mode per view.
        for (const [scopeKey, rec] of this.panes.entries()) {
            const { canvas, laneKeys, viewKey, baseRange } = rec;
            if (laneKeys.length === 0) {
                continue;
            }
            const lanes: Float32Array[] = [];
            const bufferKeys: ScopeBufferKey[] = [];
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

            for (const laneKey of laneKeys) {
                const entry = frames.get(laneKey);
                if (!entry) {
                    continue;
                }
                const { key, data, stats } = entry;
                bufferKeys.push(key);
                lanes.push(data);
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
                if (
                    stats.triggerLevel !== undefined &&
                    Number.isFinite(stats.triggerLevel) &&
                    triggerLevel === null
                ) {
                    triggerLevel = stats.triggerLevel;
                }
                if (
                    stats.detectedHz !== undefined &&
                    Number.isFinite(stats.detectedHz) &&
                    stats.detectedHz > 0
                ) {
                    detectedHzs.push(stats.detectedHz);
                }
                if (stats.chordName && !chordName) {
                    chordName = stats.chordName;
                }
                if (Number.isFinite(stats.min) && stats.min < min) {
                    min = stats.min;
                }
                if (Number.isFinite(stats.max) && stats.max > max) {
                    max = stats.max;
                }
                if (
                    stats.bounds &&
                    Number.isFinite(stats.bounds[0]) &&
                    Number.isFinite(stats.bounds[1])
                ) {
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
            if (!Number.isFinite(min) || !Number.isFinite(max)) {
                min = 0;
                max = 0;
            }

            this.lastBufferKeys.set(scopeKey, bufferKeys);

            let agg = groupAggs.get(viewKey);
            if (!agg) {
                agg = {
                    activeMode: 'roll',
                    allBounded: true,
                    allGateOrTrig: true,
                    baseRange,
                    boundsHi: -Infinity,
                    boundsLo: Infinity,
                    dragging: false,
                    max: -Infinity,
                    min: Infinity,
                    triggerLevel: null,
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
            agg.activeMode = mergeActiveMode(
                agg.activeMode,
                aggregateActiveModes(activeMode),
            );
            if (triggerLevel !== null && agg.triggerLevel === null) {
                agg.triggerLevel = triggerLevel;
            }
            if (scopeChromeOf(canvas)?.isDraggingTrigger()) {
                agg.dragging = true;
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
                scopeKey,
                timebaseLabel,
                triggerLevel,
                triggerOffset,
                validEnd,
                validStart,
                viewKey,
            });
        }

        // Settle steady vertical range & sync authoritative engine trigger state per view.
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
                max: Number.isFinite(agg.max) ? agg.max : 0,
                min: Number.isFinite(agg.min) ? agg.min : 0,
            });

            // Keep trigger mode/threshold synced with authoritative engine stats
            // so tab switches or zone rebuilds never leave stale toggle state.
            const observedMode: 'roll' | 'trig' | 'single' =
                agg.activeMode === 'roll'
                    ? 'roll'
                    : agg.activeMode === 'arm' || agg.activeMode === 'single'
                      ? 'single'
                      : 'trig';
            this.triggerModes.set(viewKey, observedMode);
            if (
                !agg.dragging &&
                agg.triggerLevel !== null &&
                !this.triggerThresholdOverrides.has(viewKey)
            ) {
                this.triggerThresholds.set(viewKey, agg.triggerLevel);
            }

            if (!this.syncedDefaultRange.has(viewKey)) {
                this.syncedDefaultRange.add(viewKey);
                if (agg.allGateOrTrig) {
                    const gateDefault: [number, number] = [0, 5];
                    this.activeRanges.set(viewKey, gateDefault);
                    this.groupBarOfView(viewKey)?.syncRangeFromDefault(
                        gateDefault,
                    );
                    for (const [, rec] of this.siblingPanes(viewKey)) {
                        scopeChromeOf(rec.canvas)?.syncRangeFromDefault(
                            gateDefault,
                        );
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
                timebaseLabel,
                triggerLevel,
                triggerOffset,
                validEnd,
                validStart,
                viewKey,
            } = snap;
            const range = sharedRanges.get(viewKey) ?? [-5, 5];
            const agg = groupAggs.get(viewKey);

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

            const paneMode = aggregateActiveModes(activeMode);
            const groupBar = scopeGroupBarOf(canvas);
            const scopeChrome = scopeChromeOf(canvas);
            if (scopeChrome) {
                scopeChrome.update({
                    activeMode: paneMode,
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
                groupBar?.setActiveMode(agg?.activeMode ?? paneMode);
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
