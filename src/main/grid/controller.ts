/**
 * Plays the grid session on a grid controller: keys become gestures through
 * `GridInput`, and a frame loop lights the selected tab's view, its playing
 * steps and the tabs, from the playheads the engine publishes.
 */
import { GridInput } from '../../shared/grid/input';
import {
    playingSteps,
    stepInLoop,
    type GridTab,
} from '../../shared/grid/model';
import { frameLevels, renderFrame } from '../../shared/grid/render';
import type { GridSession } from './session';
import type { GridSurface } from './surface';

/** A frame every 16 ms: 60 fps at most. */
const FRAME_MS = 16;

/** How long a tab or lane stays lit after it starts a step. */
const FLASH_MS = 90;

export interface GridControllerHost {
    session: GridSession;
    /** The playhead each `$cycle` of `ids` last played at; NaN for none. */
    positions(ids: string[]): number[];
    /** Undo the editor's last change to `$grid` `id`'s steps. */
    undo(id: string): void;
}

export class GridController {
    private surface: GridSurface | null = null;
    private stopKeys: (() => void) | null = null;
    private timer: ReturnType<typeof setInterval> | null = null;
    private readonly input: GridInput;
    /** Per tab, per lane: the step it played in the last frame. */
    private readonly lastSteps = new Map<string, (string | null)[]>();
    /** Until when each tab (by id) and lane (`id:lane`) flashes. */
    private readonly flashes = new Map<string, number>();
    private tabs: GridTab[] = [];
    private playing: ({ step: number; loop: number } | null)[][] = [];

    constructor(private readonly host: GridControllerHost) {
        this.input = new GridInput({
            gesture: (gesture) => host.session.gesture(gesture),
            playingLoop: (lane) =>
                this.playing[this.selectedIndex()]?.[lane]?.loop ?? null,
            select: (index) => {
                const id = host.session.tabIds[index];
                if (id !== undefined) host.session.select(id);
            },
            selected: () => this.selectedIndex(),
            tabs: () => this.tabs,
            undo: () => {
                const id = host.session.selected;
                if (id !== null) host.undo(id);
            },
        });
    }

    /** Play on `surface`, or on no grid. */
    setSurface(surface: GridSurface | null): void {
        if (surface === this.surface) {
            return;
        }
        this.stopKeys?.();
        this.stopKeys = null;
        this.surface = surface;
        if (this.timer) {
            clearInterval(this.timer);
            this.timer = null;
        }
        if (!surface) {
            return;
        }
        this.input.resize(surface.cols, surface.rows);
        this.refresh();
        this.stopKeys = surface.keys((x, y, down) => {
            this.refresh();
            this.input.key(x, y, down);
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
        const positions = this.host.positions(this.tabs.map(({ id }) => id));
        this.playing = this.tabs.map((tab, t) =>
            playingSteps(tab, Number.isNaN(positions[t]) ? null : positions[t]),
        );
    }

    /** Light the grid. A tab, or a lane of the selected tab, that has just
     *  started a step flashes. */
    frame(): void {
        const surface = this.surface;
        if (!surface) {
            return;
        }
        this.refresh();
        const now = Date.now();
        this.tabs.forEach((tab, t) =>
            this.noteStarts(tab, this.playing[t], now),
        );
        const selected = this.selectedIndex();
        const selectedTab = this.tabs[selected];
        const flashing = {
            lanes: new Set(
                (selectedTab?.voices ?? []).flatMap((_, lane) =>
                    (this.flashes.get(`${selectedTab.id}:${lane}`) ?? 0) > now
                        ? [lane]
                        : [],
                ),
            ),
            tabs: new Set(
                this.tabs.flatMap((tab, t) =>
                    (this.flashes.get(tab.id) ?? 0) > now ? [t] : [],
                ),
            ),
        };
        const cells = renderFrame({
            cols: surface.cols,
            flashing,
            playing: this.playing,
            rows: surface.rows,
            selected,
            tabs: this.tabs,
            ui: this.input.ui(),
        });
        surface.draw(frameLevels(cells, surface.varibright, true));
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
