import type { TransportSnapshot } from '../../shared/ipcTypes';
import type { ScopeView } from '../types/editor';
import { PianorollCanvases } from './pianoroll/pianorollCanvases';
import { scopeChromeOf } from './scopeChrome';
import { ScopeControls } from './scopeControls';
import { drawScopeFrames } from './scopeFrameRenderer';
import type { ScopeFrames } from './scopeFrames';
import { scopeGroupBarOf } from './scopeGroupBar';
import { ScopeViewRegistry } from './scopeViewRegistry';
import { createViewState } from './scopeViewState';

export { type ScopeFrames, toScopeFrames } from './scopeFrames';

/**
 * The editor's scope canvases, drawn outside React from each poll of the
 * engine.
 */
export class ScopeCanvases {
    private readonly canvases = new Map<string, HTMLCanvasElement>();
    private readonly views = new ScopeViewRegistry();
    private readonly pianorolls = new PianorollCanvases(this.canvases);
    private readonly controls = new ScopeControls(this.views, {
        draw: (frames) => this.draw(frames),
        redrawLast: () => {
            if (this.lastFrames) {
                this.draw(this.lastFrames);
            }
        },
    });
    /** Most recent scope frame snapshot, replayed once after batched pane registration. */
    private lastFrames: ScopeFrames | null = null;
    private replayScheduled = false;

    /** Take the running patch's views, updating piano rolls and resetting state for changed/removed scopes. */
    setViews(views: ScopeView[]): void {
        this.views.setViews(views);
        this.pianorolls.setViews(views);
    }

    /** Whether any mounted pianoroll canvas needs live module state polling. */
    hasMountedRecordedPianoroll(): boolean {
        return this.pianorolls.hasMountedRecorded();
    }

    /** Redraw every mounted pianoroll from its last frame with current theme colors. */
    redrawPianorolls(): void {
        this.pianorolls.redraw();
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
        this.pianorolls.draw(transport, moduleStates);
    }

    /**
     * Redraw remounted canvases from their last frames once the current React
     * commit settles: a re-run mounts a reused key's canvas before `setViews`
     * evicts the previous patch's frames, so drawing at `register` would show
     * them.
     */
    private scheduleReplay(): void {
        if (this.replayScheduled) {
            return;
        }
        this.replayScheduled = true;
        queueMicrotask(() => {
            this.replayScheduled = false;
            if (this.lastFrames && this.views.panes.size > 0) {
                this.draw(this.lastFrames);
            }
            this.redrawPianorolls();
        });
    }

    readonly register = (key: string, canvas: HTMLCanvasElement): void => {
        const prev = this.canvases.get(key);
        if (prev && prev !== canvas) {
            this.pianorolls.detach(prev);
        }
        this.canvases.set(key, canvas);
        if (this.pianorolls.attach(key, canvas)) {
            this.scheduleReplay();
        }
        const scopeChrome = scopeChromeOf(canvas);
        if (!scopeChrome) {
            return;
        }

        const viewKey = canvas.dataset.scopeViewKey || key;
        const laneKeys = canvas.dataset.scopeLaneKeys
            ? (JSON.parse(canvas.dataset.scopeLaneKeys) as string[])
            : [];
        this.views.panes.set(key, { canvas, laneKeys, viewKey });

        let state = this.views.viewStates.get(viewKey);
        if (!state) {
            state = createViewState(this.views.scopeViews.get(viewKey));
            this.views.viewStates.set(viewKey, state);
        }

        this.controls.bindChrome(viewKey, scopeChrome);
        scopeChrome.onResize = () => {
            this.views.lastDrawn.get(key)?.();
        };

        const groupBar = scopeGroupBarOf(canvas);
        if (groupBar && state.groupBar !== groupBar) {
            state.groupBar = groupBar;
            this.controls.bindGroupBar(viewKey, groupBar);
        }

        this.views.syncViewChrome(viewKey, state);
        if (
            this.lastFrames &&
            laneKeys.some((lk) => this.lastFrames!.has(lk))
        ) {
            this.scheduleReplay();
        }
    };

    readonly unregister = (key: string): void => {
        this.pianorolls.detach(this.canvases.get(key));
        this.canvases.delete(key);
        this.views.removePane(key);
    };

    draw(frames: ScopeFrames): void {
        this.lastFrames = frames;
        drawScopeFrames(this.views, frames);
    }
}
