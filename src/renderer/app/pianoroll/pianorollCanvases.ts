import type {
    PianorollColor,
    PianorollDef,
    PianorollLiveState,
} from '../../../shared/dsl/pianorollTypes';
import type { TransportSnapshot } from '../../../shared/ipcTypes';
import type { ScopeView } from '../../types/editor';
import {
    type RollColors,
    drawPianoroll,
    readRollColors,
} from './drawPianoroll';
import { chromeOf } from './pianorollChrome';
import { type RollFrame, patternFrame, signalFrame } from './pianorollFrame';

interface LastPianoroll {
    frame: RollFrame;
    color: PianorollColor;
    beatsPerBar: number;
}

/** The piano rolls among the editor's scope canvases, drawn from each poll. */
export class PianorollCanvases {
    /** Mounted pianoroll canvases, by canvas key. */
    private readonly canvases = new Map<string, HTMLCanvasElement>();
    /** The piano rolls among the views, by canvas key. */
    private pianorolls = new Map<string, PianorollDef>();
    /** Each roll's last frame, so a roll redraws on resize, tab switch, or theme change while stopped. */
    private readonly lastPianorolls = new Map<string, LastPianoroll>();

    /** Take the running patch's piano rolls, dropping last frames of rolls that changed. */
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
            }
        }
    }

    /**
     * Mount `canvas` for `key` and wire its roll chrome to redraw on resize.
     * Returns whether the roll has a saved frame to replay.
     */
    register(key: string, canvas: HTMLCanvasElement): boolean {
        const prev = this.canvases.get(key);
        if (prev && prev !== canvas) {
            this.detach(prev);
        }
        this.canvases.set(key, canvas);
        const chrome = chromeOf(canvas);
        if (!chrome) {
            return false;
        }
        chrome.onResize = () => this.drawLast(key);
        return this.lastPianorolls.has(key);
    }

    unregister(key: string): void {
        const prev = this.canvases.get(key);
        if (prev) {
            this.detach(prev);
            this.canvases.delete(key);
        }
    }

    private detach(canvas: HTMLCanvasElement): void {
        const chrome = chromeOf(canvas);
        if (chrome) {
            chrome.onResize = null;
        }
    }

    /** Whether any mounted pianoroll canvas needs live module state polling. */
    hasMountedRecorded(): boolean {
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
    redraw(): void {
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
    draw(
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

    private drawLast(key: string, colors?: RollColors): void {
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
}
