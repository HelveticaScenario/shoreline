import type { ScopeStats } from '@modular/core';
import type {
    PianorollDef,
    PianorollLiveState,
} from '../../shared/dsl/pianorollTypes';
import type { TransportSnapshot } from '../../shared/ipcTypes';
import type { ScopeView } from '../types/editor';
import { drawOscilloscope, readScopeColors } from './oscilloscope';
import { drawPianoroll, readRollColors } from './pianoroll/drawPianoroll';
import { chromeOf } from './pianoroll/pianorollChrome';
import { patternFrame, signalFrame } from './pianoroll/pianorollFrame';

/** One poll of the engine's scope buffers, by buffer key. */
export type ScopeFrames = Map<
    string,
    { data: Float32Array; stats: ScopeStats }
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
    /** Pending animation-frame redraws for resized rolls, keyed by canvas key. */
    private readonly pendingRedraw = new Map<string, number>();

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

    readonly register = (key: string, canvas: HTMLCanvasElement): void => {
        this.canvases.set(key, canvas);
        const chrome = chromeOf(canvas);
        if (chrome) {
            chrome.onResize = () => {
                if (this.pendingRedraw.has(key)) {
                    return;
                }
                const id = requestAnimationFrame(() => {
                    this.pendingRedraw.delete(key);
                    this.lastDrawn.get(key)?.();
                });
                this.pendingRedraw.set(key, id);
            };
        }
    };

    readonly unregister = (key: string): void => {
        const pending = this.pendingRedraw.get(key);
        if (pending !== undefined) {
            cancelAnimationFrame(pending);
            this.pendingRedraw.delete(key);
        }
        this.canvases.delete(key);
        this.lastDrawn.delete(key);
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
