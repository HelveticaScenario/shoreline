import type { TransportSnapshot } from '../../shared/ipcTypes';
import type { ScopeView } from '../types/editor';
import { BlockListeners } from '../performance/inlineBlocks';
import {
    type LastPianoroll,
    PianorollCanvases,
} from './pianoroll/pianorollCanvases';
import type { ScopeChrome } from './scopeChrome';
import { ScopeControls } from './scopeControls';
import { drawScopeFrames } from './scopeFrameRenderer';
import type { ScopeFrames } from './scopeFrames';
import type { ScopeGroupBar } from './scopeGroupBar';
import { ScopeViewRegistry } from './scopeViewRegistry';
import { type PaneReading, readPane } from './scopeReading';
import type { ScopeViewState, ScopeZoneHeight } from './scopeViewState';

export {
    type ScopeFrames,
    scopeBufferKeyFromLane,
    scopeBufferKeyToString,
    toScopeFrames,
} from './scopeFrames';

export type ScopeCanvasRegistration =
    | {
          kind: 'pianoroll';
          canvas: HTMLCanvasElement;
      }
    | {
          kind: 'oscilloscope';
          canvas: HTMLCanvasElement;
          viewKey: string;
          laneKeys: string[];
          chrome: ScopeChrome;
          groupBar: ScopeGroupBar | null;
          zoneHeight: ScopeZoneHeight;
      };

/**
 * The editor's scope canvases, drawn outside React from each poll of the
 * engine.
 */
export class ScopeCanvases {
    private readonly listeners = new BlockListeners();
    private readonly views = new ScopeViewRegistry();
    private readonly pianorolls = new PianorollCanvases();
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
        this.listeners.notify();
    }

    /** Whether any piano roll on screen needs live module state polling. */
    hasShownRecordedPianoroll(): boolean {
        return this.pianorolls.hasShownRecorded();
    }

    /** Whether the performance view shows the views, mounted or not. */
    setWatched(watched: boolean): void {
        this.pianorolls.watched = watched;
    }

    /** Calls `listener` when a view comes, goes or has something new to draw. */
    readonly onChange = this.listeners.add;

    /** The live state of oscilloscope view `key`, once it has been mounted. */
    stateOf(key: string): ScopeViewState | undefined {
        return this.views.getState(key);
    }

    /** What the last poll holds for the lanes `laneKeys` name. */
    read(laneKeys: readonly string[]): PaneReading | null {
        return this.lastFrames && readPane(laneKeys, this.lastFrames);
    }

    /** The last frame of piano roll `key`. */
    lastRoll(key: string): LastPianoroll | undefined {
        return this.pianorolls.lastFrame(key);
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
        this.listeners.notify();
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
            this.pianorolls.redraw();
        });
    }

    readonly register = (
        key: string,
        registration: ScopeCanvasRegistration,
    ): void => {
        if (registration.kind === 'pianoroll') {
            if (this.pianorolls.register(key, registration.canvas)) {
                this.scheduleReplay();
            }
            return;
        }

        const { canvas, chrome, groupBar, laneKeys, viewKey, zoneHeight } =
            registration;
        const state = this.views.addPane({
            canvas,
            chrome,
            key,
            laneKeys,
            viewKey,
            zoneHeight,
        });
        const newGroupBar =
            groupBar && state.groupBar !== groupBar ? groupBar : null;
        if (newGroupBar) {
            state.groupBar = newGroupBar;
        }
        this.controls.bind(viewKey, chrome, newGroupBar);
        this.views.syncViewChrome(viewKey, state);

        if (
            this.lastFrames &&
            laneKeys.some((lk) => this.lastFrames!.has(lk))
        ) {
            this.scheduleReplay();
        }
    };

    readonly unregister = (key: string): void => {
        this.pianorolls.unregister(key);
        this.views.removePane(key);
    };

    draw(frames: ScopeFrames): void {
        this.lastFrames = frames;
        drawScopeFrames(this.views, frames);
        this.listeners.notify();
    }
}
