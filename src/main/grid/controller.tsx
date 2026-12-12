/**
 * Plays the grid session on a grid controller: `GridApp` turns its keys into
 * gestures, and a frame loop renders it from the session's tabs and the
 * playheads the engine publishes.
 */
import {
    laneSpeed,
    playingSteps,
    playingStruct,
    stepInLoop,
    type GridTab,
} from '../../shared/grid/model';
import { GridApp } from '../../shared/grid/ui/GridApp';
import { createGridRoot } from '../../shared/grid/ui/renderer';
import type { GridSession } from './session';
import type { GridSurface } from './surface';

/** A frame every 16 ms: 60 fps at most. */
const FRAME_MS = 16;

/** How long a tab or lane stays lit after it starts a step, at most: it goes
 *  dark halfway through the step, so steps played back to back still blink. */
const FLASH_MS = 60;

export interface GridControllerHost {
    session: GridSession;
    /** The playhead each `$cycle` of `ids` last played at; NaN for none. */
    positions(ids: string[]): number[];
}

export class GridController {
    private surface: GridSurface | null = null;
    private stopKeys: (() => void) | null = null;
    private timer: ReturnType<typeof setInterval> | null = null;
    private readonly root = createGridRoot();
    /** Per tab, per lane: the step it played in the last frame. */
    private readonly lastSteps = new Map<string, (string | null)[]>();
    /** Until when each tab (by id) and lane (`id:lane`) flashes. */
    private readonly flashes = new Map<string, number>();
    private tabs: GridTab[] = [];
    private playing: ({ step: number; loop: number } | null)[][] = [];
    /** The playhead of each tab, in cycles. */
    private positions: (number | null)[] = [];

    constructor(private readonly host: GridControllerHost) {}

    /** Play on `surface`, or on no grid. */
    setSurface(surface: GridSurface | null): void {
        if (surface === this.surface) {
            return;
        }
        this.stopKeys?.();
        this.stopKeys = null;
        this.root.releaseAll();
        this.surface = surface;
        if (this.timer) {
            clearInterval(this.timer);
            this.timer = null;
        }
        if (!surface) {
            return;
        }
        this.stopKeys = surface.keys((x, y, down) => {
            this.render();
            this.root.key(x, y, down);
            this.frame();
        });
        this.timer = setInterval(() => this.frame(), FRAME_MS);
    }

    stop(): void {
        this.setSurface(null);
    }

    private selectedIndex(): number {
        const id = this.host.session.selected;
        return id === null ? -1 : this.tabs.findIndex((tab) => tab.id === id);
    }

    /** Read the tabs and where they play now. */
    private refresh(): void {
        this.tabs = this.host.session.gridTabs;
        this.positions = this.host
            .positions(this.tabs.map(({ id }) => id))
            .map((position) => (Number.isNaN(position) ? null : position));
        this.playing = this.tabs.map((tab, t) =>
            playingSteps(tab, this.positions[t]),
        );
    }

    /** Light the grid. */
    frame(): void {
        if (this.surface) {
            this.render();
            this.surface.draw(this.root.levels());
        }
    }

    /** Render the grid from the tabs as they play now. A tab, or a lane of
     *  the selected tab, that has just started a step flashes. */
    private render(): void {
        this.refresh();
        const now = Date.now();
        this.tabs.forEach((tab, t) =>
            this.noteStarts(tab, this.playing[t], now),
        );
        const selected = this.selectedIndex();
        const selectedTab = this.tabs[selected];
        /** Whether lane `lane` of tab `t` is in the first half of its step. */
        const early = (t: number, lane = 0) => {
            const position = this.positions[t];
            if (position === null || position === undefined) return false;
            const slot = position * laneSpeed(this.tabs[t], lane);
            return slot - Math.floor(slot) < 0.5;
        };
        const flashing = {
            lanes: new Set(
                (selectedTab?.voices ?? []).flatMap((_, lane) =>
                    (this.flashes.get(`${selectedTab.id}:${lane}`) ?? 0) >
                        now && early(selected, lane)
                        ? [lane]
                        : [],
                ),
            ),
            tabs: new Set(
                this.tabs.flatMap((tab, t) =>
                    (this.flashes.get(tab.id) ?? 0) > now && early(t)
                        ? [t]
                        : [],
                ),
            ),
        };
        const { session } = this.host;
        this.root.render(
            <GridApp
                flashing={flashing}
                onGesture={(gesture) => session.gesture(gesture)}
                onLive={(note) => session.playLive(note)}
                onSelect={(index) => {
                    const id = session.tabIds[index];
                    if (id !== undefined) session.select(id);
                }}
                playing={this.playing}
                selected={selected}
                structPlaying={
                    selectedTab &&
                    playingStruct(selectedTab, this.positions[selected] ?? null)
                }
                tabs={this.tabs}
            />,
        );
    }

    private noteStarts(
        tab: GridTab,
        playing: ({ step: number; loop: number } | null)[],
        now: number,
    ): void {
        const last = this.lastSteps.get(tab.id) ?? [];
        const current = playing.map((p) => (p ? `${p.loop}:${p.step}` : null));
        current.forEach((at, lane) => {
            const p = playing[lane];
            const step = p && tab.voices[lane]?.[p.step];
            if (at === null || at === last[lane] || !step) {
                return;
            }
            const plays = stepInLoop(step, p.loop);
            if (plays.kind === 'played' || plays.kind === 'other') {
                this.flashes.set(tab.id, now + FLASH_MS);
                this.flashes.set(`${tab.id}:${lane}`, now + FLASH_MS);
            }
        });
        this.lastSteps.set(tab.id, current);
    }
}
