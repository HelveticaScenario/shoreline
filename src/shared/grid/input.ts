/**
 * Turns presses on a grid into gestures on the selected `$grid`, and keeps
 * what the player has chosen on the grid (view, page, octave, lens…) per tab.
 *
 * A step toggles only on a tap: a short press with no other key pressed while
 * it was down. Holding a step shows it, or picks its notes or ties it, and
 * leaves it as it was. Holding the edit key and pressing a step sets the
 * length, the way kria's loop key does.
 */
import type { GridGesture } from './gestures';
import {
    gridLayout,
    keyAt,
    stepsPerPage,
    type GridControl,
    type GridLayout,
} from './layout';
import { stepInLoop, type GridTab } from './model';
import { barValueIndex, PARAM_PAGE_ORDER, PARAM_PAGES } from './params';
import { midiOf, noteName } from './pitch';
import type { GridUiState } from './render';

export interface GridInputHost {
    tabs(): GridTab[];
    selected(): number;
    select(index: number): void;
    gesture(gesture: GridGesture): void;
    undo(): void;
    /** The loop lane `lane` of the selected tab plays now. */
    playingLoop(lane: number): number | null;
}

/** C3, the keyboard's lowest key until it is moved. */
const DEFAULT_LOW = 48;

export function defaultUi(): GridUiState {
    return {
        firstLane: 0,
        held: [],
        lane: 0,
        lens: null,
        low: DEFAULT_LOW,
        rollLow: DEFAULT_LOW,
        note: null,
        page: 0,
        paramPage: 'velocity',
        shift: false,
        copying: false,
        view: 'edit',
    };
}

interface Down {
    /** Another key was pressed while this one was held. */
    used: boolean;
    /** When it went down, in ms. */
    at: number;
}

/** The most steps a sequence or lane is made to loop over. */
const MAX_STEPS = 256;

/** The longest press that is a tap, in ms. */
export const TAP_MS = 300;

export class GridInput {
    private layout: GridLayout;
    private readonly uis = new Map<string, GridUiState>();
    private readonly down = new Map<string, Down>();
    private shift = false;
    private paramsHeld = false;
    private editHeld = false;
    private copyHeld = false;
    /** The control each control-row key pressed is, by column, as it was
     *  when pressed: ⇧ may change layers before it is let go. */
    private readonly controlsDown = new Map<number, GridControl | null>();
    /** While copy is held: the step tapped first, which later taps take. */
    private copySource: string | null = null;
    /** Note mode: each step pressed while another was held, and the step it
     *  ties from when let go with no key pressed meanwhile. */
    private readonly tieFrom = new Map<string, number>();

    constructor(
        private readonly host: GridInputHost,
        cols = 16,
        rows = 8,
        private readonly now: () => number = Date.now,
    ) {
        this.layout = gridLayout(cols, rows);
    }

    resize(cols: number, rows: number): void {
        this.layout = gridLayout(cols, rows);
        this.down.clear();
        this.controlsDown.clear();
        this.tieFrom.clear();
        for (const ui of this.uis.values()) {
            ui.held = [];
        }
    }

    /** What the player has chosen for the selected tab. */
    ui(): GridUiState {
        const tab = this.tab();
        const id = tab?.id ?? '';
        let ui = this.uis.get(id);
        if (!ui) {
            ui = defaultUi();
            this.uis.set(id, ui);
        }
        ui.shift = this.shift;
        return ui;
    }

    key(x: number, y: number, isDown: boolean): void {
        const { controlRow, tabRow } = this.layout;
        const at = `${x},${y}`;
        const held = this.down.get(at);
        if (isDown) {
            for (const other of this.down.values()) {
                other.used = true;
            }
            this.down.set(at, { at: this.now(), used: false });
        } else {
            this.down.delete(at);
        }
        if (y === tabRow) {
            if (isDown) this.pressTab(x);
        } else if (y === controlRow) {
            this.pressControl(x, isDown);
        } else {
            this.pressArea(x, y, isDown, held);
        }
    }

    /** Whether a press that just ended was a tap. */
    private tapped(held: Down | undefined): held is Down {
        return !!held && !held.used && this.now() - held.at <= TAP_MS;
    }

    private tab(): GridTab | undefined {
        return this.host.tabs()[this.host.selected()];
    }

    private pressTab(x: number): void {
        const index = (this.shift ? this.layout.cols : 0) + x;
        if (
            index >= this.host.tabs().length ||
            index === this.host.selected()
        ) {
            return;
        }
        // A step held on the tab left is let go on the next one.
        this.ui().held = [];
        this.tieFrom.clear();
        this.copySource = null;
        this.host.select(index);
    }

    private controlAt(x: number): GridControl | null {
        const { controls } = this.layout;
        return controls[this.shift ? controls.length - 1 : 0][x] ?? null;
    }

    private pressControl(x: number, isDown: boolean): void {
        const control = isDown
            ? this.controlAt(x)
            : (this.controlsDown.get(x) ?? this.controlAt(x));
        if (isDown) {
            this.controlsDown.set(x, control);
        } else {
            this.controlsDown.delete(x);
        }
        if (control === 'shift') {
            this.shift = isDown;
            return;
        }
        if (control === 'params') {
            this.paramsHeld = isDown;
        }
        if (control === 'edit') {
            this.editHeld = isDown;
        }
        if (control === 'copy') {
            this.copyHeld = isDown;
            const ui = this.ui();
            ui.copying = isDown;
            if (!isDown && this.copySource !== null) {
                const source = this.copySource;
                ui.held = ui.held.filter((h) => h !== source);
                this.copySource = null;
            }
            return;
        }
        if (!isDown || control === null) {
            return;
        }
        const ui = this.ui();
        const tab = this.tab();
        switch (control) {
            case 'edit':
            case 'params':
                ui.view = control;
                return;
            case 'roll':
                if (tab?.mode === 'note') ui.view = 'roll';
                return;
            case 'pagePrev':
            case 'pageNext': {
                const by = control === 'pageNext' ? 1 : -1;
                if (this.copyHeld && tab && ui.view === 'edit') {
                    this.copyPage(tab, ui, by);
                } else {
                    ui.page = Math.min(
                        this.lastPage(),
                        Math.max(0, ui.page + by),
                    );
                }
                return;
            }
            case 'down':
            case 'up':
                this.move(control === 'up' ? 1 : -1);
                return;
            case 'lens1':
            case 'lens2':
            case 'lens3':
            case 'lens4': {
                const loop = Number(control.slice(4)) - 1;
                ui.lens = ui.lens === loop ? null : loop;
                return;
            }
            case 'undo':
                this.host.undo();
        }
    }

    /** Copy the page shown onto the page `by` pages on, and show that one. */
    private copyPage(tab: GridTab, ui: GridUiState, by: number): void {
        const perPage = stepsPerPage(this.layout, tab.mode === 'kit');
        const page = ui.page + by;
        if (page < 0 || (page + 1) * perPage > MAX_STEPS) {
            return;
        }
        this.host.gesture({
            count: perPage,
            from: ui.page * perPage,
            to: page * perPage,
            type: 'pastePage',
        });
        ui.page = page;
    }

    /**
     * While copy is held, a step press picks the step to copy, then copies it
     * onto each step pressed after. True when the press was taken.
     */
    private pressCopy(
        id: string,
        x: number,
        y: number,
        paste: () => void,
    ): boolean {
        if (!this.copyHeld) {
            return false;
        }
        if (this.copySource === null) {
            this.copySource = id;
            this.ui().held = [id];
            const down = this.down.get(`${x},${y}`);
            if (down) down.used = true;
        } else if (id !== this.copySource) {
            paste();
        }
        return true;
    }

    /** −/+: the lanes shown in kit mode, Roll's pitches a screen at a time, or
     *  the keyboard's octave. */
    private move(by: number): void {
        const ui = this.ui();
        if (this.tab()?.mode === 'kit') {
            const last = Math.max(
                0,
                (this.tab()?.voices.length ?? 0) - this.layout.kitLanes,
            );
            ui.firstLane = Math.min(last, Math.max(0, ui.firstLane + by));
        } else if (ui.view === 'roll') {
            const rows = this.layout.barRows;
            ui.rollLow = Math.min(
                127 - rows + 1,
                Math.max(0, ui.rollLow + rows * by),
            );
        } else {
            ui.low = Math.min(108, Math.max(0, ui.low + 12 * by));
        }
    }

    /** The last page with steps on it, and one more to grow into. */
    private lastPage(): number {
        const tab = this.tab();
        if (!tab) return 0;
        const kit = tab.mode === 'kit';
        const perPage =
            this.ui().view === 'edit'
                ? stepsPerPage(this.layout, kit)
                : this.layout.cols;
        const longest = Math.max(
            tab.stepsPerCycle,
            ...tab.voices.map((v) => v?.length ?? 0),
        );
        return Math.floor(longest / perPage);
    }

    private pressArea(
        x: number,
        y: number,
        isDown: boolean,
        held: Down | undefined,
    ): void {
        const tab = this.tab();
        if (!tab) return;
        const ui = this.ui();
        if (ui.view === 'params') {
            if (isDown) this.pressParams(tab, ui, x, y);
        } else if (ui.view === 'roll' && tab.mode === 'note') {
            if (isDown) this.pressRoll(tab, ui, x, y);
        } else if (tab.mode === 'kit') {
            this.pressKit(ui, x, y, isDown, held);
        } else {
            this.pressNotes(tab, ui, x, y, isDown, held);
        }
    }

    /** The loop an edit of lane `lane` changes: the lens's, or the playing one. */
    private loopFor(lane: number): number {
        return this.ui().lens ?? this.host.playingLoop(lane) ?? 0;
    }

    private pressNotes(
        tab: GridTab,
        ui: GridUiState,
        x: number,
        y: number,
        isDown: boolean,
        held: Down | undefined,
    ): void {
        const { cols, noteStepRows } = this.layout;
        if (y >= noteStepRows) {
            if (isDown) this.pressKey(tab, ui, x, y - noteStepRows);
            return;
        }
        const step = ui.page * stepsPerPage(this.layout, false) + y * cols + x;
        const id = String(step);
        if (isDown) {
            if (
                this.pressCopy(id, x, y, () =>
                    this.host.gesture({
                        from: Number(this.copySource),
                        to: step,
                        type: 'paste',
                    }),
                )
            ) {
                return;
            }
            if (this.editHeld) {
                this.host.gesture({ length: step + 1, type: 'length' });
                return;
            }
            if (ui.held.length > 0) {
                if (!ui.held.includes(id)) {
                    this.tieFrom.set(id, Number(ui.held[0]));
                    ui.held = [...ui.held, id];
                }
                return;
            }
            if (this.shift) {
                this.host.gesture({ count: 2, step, type: 'loops' });
                return;
            }
            ui.held = [id];
            return;
        }
        if (ui.held.includes(id) && id !== this.copySource) {
            const from = this.tieFrom.get(id);
            this.tieFrom.delete(id);
            ui.held = ui.held.filter((h) => h !== id);
            if (from !== undefined) {
                if (held && !held.used && step > from) {
                    this.host.gesture({ from, to: step, type: 'tie' });
                }
            } else if (this.tapped(held)) {
                this.host.gesture({
                    loop: this.loopFor(0),
                    step,
                    type: 'toggle',
                });
            }
        }
    }

    /** A key: the next note to write, or, with steps held, that note added
     *  to or taken from the notes the first held step plays. */
    private pressKey(
        tab: GridTab,
        ui: GridUiState,
        x: number,
        row: number,
    ): void {
        const midi = keyAt(this.layout, ui.low, x, row);
        if (midi === null) return;
        const note = noteName(midi, tab.flats);
        if (ui.held.length === 0) {
            ui.note = note;
            this.host.gesture({ note, type: 'key' });
            return;
        }
        const loop = this.loopFor(0);
        const step = stepInLoop(
            tab.voices[0]?.[Number(ui.held[0])] ?? { kind: 'rest' },
            loop,
        );
        const playing = step.kind === 'played' ? step.notes : [];
        const notes = playing.some((n) => midiOf(n) === midi)
            ? playing.filter((n) => midiOf(n) !== midi)
            : [...playing, note].slice(-Math.max(1, tab.lanes));
        this.host.gesture({
            loop,
            notes: notes.sort((a, b) => (midiOf(a) ?? 0) - (midiOf(b) ?? 0)),
            steps: ui.held.map(Number),
            type: 'notes',
        });
    }

    private pressKit(
        ui: GridUiState,
        x: number,
        y: number,
        isDown: boolean,
        held: Down | undefined,
    ): void {
        if (y >= this.layout.kitLanes) return;
        const lane = ui.firstLane + y;
        const step = ui.page * this.layout.cols + x;
        const id = `${lane}:${step}`;
        if (isDown) {
            ui.lane = lane;
            if (
                this.pressCopy(id, x, y, () => {
                    const [fromLane, from] = (this.copySource ?? '')
                        .split(':')
                        .map(Number);
                    this.host.gesture({
                        from,
                        fromLane,
                        lane,
                        to: step,
                        type: 'paste',
                    });
                })
            ) {
                return;
            }
            if (this.editHeld) {
                this.host.gesture({ lane, length: step + 1, type: 'length' });
                return;
            }
            if (ui.held.some((h) => h.startsWith(`${lane}:`))) {
                return;
            }
            if (this.shift) {
                this.host.gesture({ count: 2, lane, step, type: 'loops' });
                return;
            }
            ui.held = [...ui.held, id];
            return;
        }
        if (ui.held.includes(id) && id !== this.copySource) {
            ui.held = ui.held.filter((h) => h !== id);
            if (this.tapped(held)) {
                this.host.gesture({
                    lane,
                    loop: this.loopFor(lane),
                    step,
                    type: 'toggle',
                });
            }
        }
    }

    /** A cell of Roll: play that pitch on the step, or rest if it already
     *  plays only that. */
    private pressRoll(
        tab: GridTab,
        ui: GridUiState,
        x: number,
        y: number,
    ): void {
        if (y >= this.layout.barRows) return;
        const step = ui.page * this.layout.cols + x;
        const midi = ui.rollLow + (this.layout.barRows - 1 - y);
        const loop = this.loopFor(0);
        const current = tab.voices[0]?.[step];
        const shown = current && stepInLoop(current, loop);
        if (
            shown?.kind === 'played' &&
            shown.notes.length === 1 &&
            midiOf(shown.notes[0]) === midi
        ) {
            this.host.gesture({ loop, step, type: 'toggle' });
            return;
        }
        this.host.gesture({
            loop,
            notes: [noteName(midi, tab.flats)],
            steps: [step],
            type: 'notes',
        });
    }

    private pressParams(
        tab: GridTab,
        ui: GridUiState,
        x: number,
        y: number,
    ): void {
        if (this.paramsHeld) {
            const page = PARAM_PAGE_ORDER[x];
            if (page) ui.paramPage = page;
            return;
        }
        const { barRows, cols } = this.layout;
        if (y >= barRows) return;
        const page = PARAM_PAGES[ui.paramPage];
        const index = barRows - 1 - y;
        if (index >= page.values.length) return;
        const lane = tab.mode === 'kit' ? ui.lane : undefined;
        const step = ui.page * cols + x;
        const raw = tab.voices[lane ?? 0]?.[step];
        if (!raw || (raw.kind !== 'played' && raw.kind !== 'loop')) return;
        const loop = this.loopFor(lane ?? 0);
        const top = barValueIndex(ui.paramPage, raw, loop);
        const reset = top === index;
        if (ui.paramPage === 'loops') {
            this.host.gesture({
                count: reset ? 1 : page.values[index],
                lane,
                step,
                type: 'loops',
            });
            return;
        }
        const value = reset ? null : page.values[index];
        this.host.gesture({
            lane,
            loop,
            param: ui.paramPage,
            step,
            type: 'param',
            value,
        });
        if (ui.paramPage === 'velocity') {
            this.host.gesture({
                type: 'velocity',
                velocity: value ?? page.fallback,
            });
        }
    }
}
