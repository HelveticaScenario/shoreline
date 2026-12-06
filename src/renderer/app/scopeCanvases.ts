import type { ScopeStats } from '@modular/core';
import type {
    PianorollColor,
    PianorollDef,
    PianorollLiveState,
} from '../../shared/dsl/pianorollTypes';
import type { TransportSnapshot } from '../../shared/ipcTypes';
import type { ScopeView } from '../types/editor';
import { drawOscilloscope, readScopeColors } from './oscilloscope';
import {
    type RollColors,
    drawPianoroll,
    readRollColors,
} from './pianoroll/drawPianoroll';
import { chromeOf } from './pianoroll/pianorollChrome';
import {
    type RollFrame,
    patternFrame,
    signalFrame,
} from './pianoroll/pianorollFrame';

/** One poll of the engine's scope buffers, by buffer key. */
export type ScopeFrames = Map<
    string,
    { data: Float32Array; stats: ScopeStats }
>;

interface LastPianoroll {
    frame: RollFrame;
    color: PianorollColor;
    beatsPerBar: number;
}

/**
 * The editor's scope canvases, drawn outside React from each poll of the
 * engine. A canvas names its lanes and range in its data attributes.
 */
export class ScopeCanvases {
    private readonly canvases = new Map<string, HTMLCanvasElement>();
    /** The piano rolls among the views, by canvas key. */
    private pianorolls = new Map<string, PianorollDef>();
    /** Each roll's last frame, so a roll redraws on resize, tab switch, or theme change while stopped. */
    private readonly lastPianorolls = new Map<string, LastPianoroll>();
    /** Pending animation-frame redraws for resized rolls, keyed by canvas key. */
    private readonly pendingRedraw = new Map<string, number>();

    /** Take the running patch's views, so its piano roll canvases draw notes. */
    setViews(views: ScopeView[]): void {
        const prev = this.pianorolls;
        const next = new Map(
            views.flatMap((view) =>
                view.pianoroll ? [[view.key, view.pianoroll] as const] : [],
            ),
        );
        this.pianorolls = next;
        for (const key of this.lastPianorolls.keys()) {
            if (prev.get(key) !== next.get(key)) {
                this.lastPianorolls.delete(key);
                this.cancelPendingRedraw(key);
            }
        }
    }

    /** Whether any mounted pianoroll canvas needs live module state polling. */
    hasMountedRecordedPianoroll(): boolean {
        for (const [key, def] of this.pianorolls) {
            if (
                (def.kind === 'signal' || def.trace) &&
                this.canvases.has(key)
            ) {
                return true;
            }
        }
        return false;
    }

    /** Redraw every mounted pianoroll from its last frame with current theme colors. */
    redrawPianorolls(): void {
        if (this.canvases.size === 0 || this.lastPianorolls.size === 0) {
            return;
        }
        const colors = readRollColors();
        for (const key of this.canvases.keys()) {
            this.drawLast(key, colors);
        }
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
            let frame: RollFrame;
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
            const beatsPerBar = transport.timeSigNumerator;
            this.cancelPendingRedraw(key);
            this.lastPianorolls.set(key, {
                beatsPerBar,
                color: def.color,
                frame,
            });
            chromeOf(canvas)?.update(frame);
            drawPianoroll(canvas, frame, {
                beatsPerBar,
                color: def.color,
                colors,
            });
        }
    }

    private cancelPendingRedraw(key: string): void {
        const pending = this.pendingRedraw.get(key);
        if (pending !== undefined) {
            cancelAnimationFrame(pending);
            this.pendingRedraw.delete(key);
        }
    }

    private detachChrome(canvas: HTMLCanvasElement | undefined): void {
        if (!canvas) {
            return;
        }
        const chrome = chromeOf(canvas);
        if (chrome) {
            chrome.onResize = null;
        }
    }

    private drawLast(key: string, colors?: RollColors): void {
        this.cancelPendingRedraw(key);
        const canvas = this.canvases.get(key);
        const last = this.lastPianorolls.get(key);
        if (!canvas || !last) {
            return;
        }
        chromeOf(canvas)?.update(last.frame);
        drawPianoroll(canvas, last.frame, {
            beatsPerBar: last.beatsPerBar,
            color: last.color,
            colors: colors ?? readRollColors(),
        });
    }

    private scheduleRedraw(key: string): void {
        if (this.pendingRedraw.has(key)) {
            return;
        }
        const id = requestAnimationFrame(() => {
            this.pendingRedraw.delete(key);
            this.drawLast(key);
        });
        this.pendingRedraw.set(key, id);
    }

    readonly register = (key: string, canvas: HTMLCanvasElement): void => {
        const prev = this.canvases.get(key);
        if (prev && prev !== canvas) {
            this.detachChrome(prev);
        }
        this.canvases.set(key, canvas);
        const chrome = chromeOf(canvas);
        if (chrome) {
            chrome.onResize = () => this.scheduleRedraw(key);
            if (this.lastPianorolls.has(key)) {
                this.scheduleRedraw(key);
            }
        } else {
            this.cancelPendingRedraw(key);
        }
    };

    readonly unregister = (key: string): void => {
        this.cancelPendingRedraw(key);
        this.detachChrome(this.canvases.get(key));
        this.canvases.delete(key);
    };

    draw(frames: ScopeFrames): void {
        const colors = readScopeColors();
        for (const canvas of this.canvases.values()) {
            const laneKeysStr = canvas.dataset.scopeLaneKeys;
            if (!laneKeysStr) {
                continue;
            }
            const lanes: Float32Array[] = [];
            const readOffset: number[] = [];
            const triggerOffset: number[] = [];
            let min = Infinity;
            let max = -Infinity;
            for (const laneKey of JSON.parse(laneKeysStr) as string[]) {
                const entry = frames.get(laneKey);
                if (entry) {
                    lanes.push(entry.data);
                    readOffset.push(entry.stats.readOffset);
                    triggerOffset.push(entry.stats.triggerOffset);
                    if (entry.stats.min < min) {
                        min = entry.stats.min;
                    }
                    if (entry.stats.max > max) {
                        max = entry.stats.max;
                    }
                }
            }
            if (lanes.length > 0) {
                drawOscilloscope(lanes, canvas, {
                    colors,
                    range: [
                        parseFloat(canvas.dataset.scopeRangeMin || '-5'),
                        parseFloat(canvas.dataset.scopeRangeMax || '5'),
                    ],
                    stats: {
                        max,
                        min,
                        peakToPeak: max - min,
                        readOffset,
                        triggerOffset,
                    },
                });
            }
        }
    }
}
