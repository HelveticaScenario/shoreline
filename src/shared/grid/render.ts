/**
 * Draws a frame of the grid: the selected tab's view, the controls and the
 * tabs. A frame is a cell kind per key; `levelOf` lights a kind on a
 * varibright grid and `monoOf` on one whose lights are only on or off.
 */
import {
    gridLayout,
    keyAt,
    stepsPerPage,
    type GridControl,
    type GridLayout,
} from './layout';
import { isOnset, stepInLoop, type GridStep, type GridTab } from './model';
import { isBlackKey, midiOf } from './pitch';
import { barValueIndex, PARAM_PAGES, type ParamPage } from './params';

export type CellKind =
    | 'off'
    /** A step inside the lane's length that plays nothing. */
    | 'empty'
    /** A step past the lane's length that lengthening brings back. */
    | 'ghost'
    /** Roll: a step inside the length that plays nothing on a white-key
     *  row, and on a C row. Black-key rows stay dark. */
    | 'whiteRow'
    | 'cRow'
    /** Roll: the playing step's cells that play nothing. */
    | 'playhead'
    | 'onset'
    /** A step a tie holds. */
    | 'tail'
    | 'cursor'
    | 'held'
    | 'key'
    | 'blackKey'
    /** A key the current note or a held step plays. */
    | 'keyLit'
    | 'control'
    | 'controlOn'
    | 'tab'
    | 'tabSelected'
    /** A tab, or the edge of a kit lane, playing a step now. */
    | 'flash'
    | 'bar'
    | 'barTop';

export interface GridCell {
    kind: CellKind;
    /** `onset`: the step's velocity, 0–5. */
    velocity?: number;
}

export type GridView = 'edit' | 'roll' | 'params';

/** What the player has chosen on the grid, per selected tab. */
export interface GridUiState {
    view: GridView;
    /** The page of steps shown. */
    page: number;
    /** Note mode: the MIDI note of the keyboard's bottom left key, a C. */
    low: number;
    /** Note mode: the MIDI note of Roll's bottom row. */
    rollLow: number;
    /** Kit mode: the first lane shown. */
    firstLane: number;
    /** Kit mode: the lane the Params page edits. */
    lane: number;
    paramPage: ParamPage;
    /** The loop the editor shows of `<…>` steps; null follows the playing
     *  loop. */
    lens: number | null;
    shift: boolean;
    /** Copy is held: a step tapped is copied, and the steps tapped after it
     *  take it. */
    copying: boolean;
    /** The steps held down, as `lane:step` in kit mode or the step. */
    held: string[];
    /** Note mode: the key last pressed. */
    note: string | null;
}

export interface GridFrameInput {
    cols: number;
    rows: number;
    tabs: GridTab[];
    selected: number;
    ui: GridUiState;
    /** Per tab, per lane: the step playing and its loop, or null. */
    playing: ({ step: number; loop: number } | null)[][];
    /** Tabs, and lanes of the selected tab, that started a step just now. */
    flashing: { tabs: ReadonlySet<number>; lanes: ReadonlySet<number> };
}

export function renderFrame(input: GridFrameInput): GridCell[] {
    const layout = gridLayout(input.cols, input.rows);
    const cells: GridCell[] = Array.from(
        { length: layout.cols * layout.rows },
        () => ({ kind: 'off' }),
    );
    const set = (x: number, y: number, cell: GridCell) => {
        if (x >= 0 && x < layout.cols && y >= 0 && y < layout.rows) {
            cells[y * layout.cols + x] = cell;
        }
    };
    const tab = input.tabs[input.selected];
    if (tab) {
        const playing = input.playing[input.selected] ?? [];
        const view = new ViewDraw(layout, tab, input.ui, playing, set);
        if (input.ui.view === 'params') {
            view.params();
        } else if (input.ui.view === 'roll' && tab.mode === 'note') {
            view.roll();
        } else if (tab.mode === 'kit') {
            view.kit(input.flashing.lanes);
        } else {
            view.notes();
        }
    }
    drawControls(layout, tab, input.ui, set);
    drawTabs(layout, input, set);
    return cells;
}

type Set = (x: number, y: number, cell: GridCell) => void;

class ViewDraw {
    constructor(
        private readonly layout: GridLayout,
        private readonly tab: GridTab,
        private readonly ui: GridUiState,
        private readonly playing: ({ step: number; loop: number } | null)[],
        private readonly set: Set,
    ) {}

    /** The steps of lane `lane`, and how many a lane with none shows. */
    private lane(lane: number): { voice: GridStep[]; shown: number } {
        const voice = this.tab.voices[lane] ?? [];
        return {
            shown: voice.length === 0 ? this.tab.stepsPerCycle : voice.length,
            voice,
        };
    }

    /** Step `i` of lane `lane` as the lens shows it. */
    private stepAt(lane: number, i: number): GridStep | undefined {
        const step = this.tab.voices[lane]?.[i];
        if (!step) {
            return undefined;
        }
        const loop = this.ui.lens ?? this.playing[lane]?.loop ?? 0;
        return stepInLoop(step, loop);
    }

    /** Step `i` of lane `lane` as a cell, `shown` the steps it loops over. */
    private cellAt(lane: number, i: number, shown: number): GridCell {
        const voice = this.tab.voices[lane];
        if (voice && voice.length > 0 && i >= voice.length) {
            const ghost = this.tab.ghosts[lane]?.[i - voice.length];
            return ghost && ghost.kind !== 'rest'
                ? { kind: 'ghost' }
                : { kind: 'off' };
        }
        return this.stepCell(this.stepAt(lane, i), i < shown);
    }

    private stepCell(step: GridStep | undefined, inLength: boolean): GridCell {
        if (!step) {
            return { kind: inLength ? 'empty' : 'off' };
        }
        if (step.kind === 'tie') {
            return { kind: 'tail' };
        }
        if (step.kind === 'played') {
            return { kind: 'onset', velocity: step.velocity };
        }
        return isOnset(step) || step.kind === 'loop'
            ? { kind: 'onset', velocity: 5 }
            : { kind: 'empty' };
    }

    notes(): void {
        const { cols, noteStepRows } = this.layout;
        const perPage = stepsPerPage(this.layout, false);
        const { shown } = this.lane(0);
        const cursor = this.playing[0]?.step;
        for (let k = 0; k < perPage; k++) {
            const i = this.ui.page * perPage + k;
            const [x, y] = [k % cols, Math.floor(k / cols)];
            const cell = this.ui.held.includes(String(i))
                ? { kind: 'held' as const }
                : i === cursor
                  ? { kind: 'cursor' as const }
                  : this.cellAt(0, i, shown);
            this.set(x, y, cell);
        }
        this.keyboard(noteStepRows);
    }

    /** The keyboard from row `top`, laid out by `keyAt`. */
    private keyboard(top: number): void {
        const { cols, keyRows } = this.layout;
        const lit = new Set<number>();
        const current = this.ui.note === null ? null : midiOf(this.ui.note);
        if (current !== null) {
            lit.add(current);
        }
        for (const held of this.ui.held) {
            const step = this.stepAt(0, Number(held));
            if (step?.kind === 'played') {
                for (const note of step.notes) {
                    const midi = midiOf(note);
                    if (midi !== null) lit.add(midi);
                }
            }
        }
        for (let r = 0; r < keyRows; r++) {
            for (let x = 0; x < cols; x++) {
                const midi = keyAt(this.layout, this.ui.low, x, r);
                if (midi === null) continue;
                this.set(x, top + r, {
                    kind: lit.has(midi)
                        ? 'keyLit'
                        : isBlackKey(midi)
                          ? 'blackKey'
                          : 'key',
                });
            }
        }
    }

    kit(flashing: ReadonlySet<number>): void {
        const { cols, kitLanes } = this.layout;
        for (let r = 0; r < kitLanes; r++) {
            const lane = this.ui.firstLane + r;
            if (lane >= this.tab.voices.length) {
                break;
            }
            const { shown } = this.lane(lane);
            const cursor = this.playing[lane]?.step;
            for (let x = 0; x < cols; x++) {
                const i = this.ui.page * cols + x;
                const cell = this.ui.held.includes(`${lane}:${i}`)
                    ? { kind: 'held' as const }
                    : i === cursor
                      ? { kind: 'cursor' as const }
                      : x === 0 && flashing.has(lane)
                        ? { kind: 'flash' as const }
                        : this.cellAt(lane, i, shown);
                this.set(x, r, cell);
            }
        }
    }

    /** Pitches up the rows, steps across; a held note shows its ties. */
    roll(): void {
        const { barRows, cols } = this.layout;
        const { voice, shown } = this.lane(0);
        const cursor = this.playing[0]?.step;
        let sounding: number[] = [];
        for (let i = 0; i < this.ui.page * cols; i++) {
            sounding = this.rollNotes(i, sounding);
        }
        for (let x = 0; x < cols; x++) {
            const i = this.ui.page * cols + x;
            const step = this.stepAt(0, i);
            sounding = this.rollNotes(i, sounding);
            const ghost =
                voice.length > 0 && i >= voice.length
                    ? this.tab.ghosts[0]?.[i - voice.length]
                    : undefined;
            for (let r = 0; r < barRows; r++) {
                const midi = this.ui.rollLow + (barRows - 1 - r);
                const plays = sounding.includes(midi);
                const kind: CellKind = ghost
                    ? ghost.kind === 'played' &&
                      ghost.notes.some((n) => midiOf(n) === midi)
                        ? 'ghost'
                        : 'off'
                    : plays
                      ? step?.kind === 'tie'
                          ? 'tail'
                          : i === cursor
                            ? 'cursor'
                            : 'onset'
                      : i >= shown
                        ? 'off'
                        : i === cursor
                          ? 'playhead'
                          : pitchRow(midi);
                this.set(x, r, {
                    kind,
                    velocity: step?.kind === 'played' ? step.velocity : 5,
                });
            }
        }
    }

    /** The notes sounding at step `i`, given those at the step before. */
    private rollNotes(i: number, before: number[]): number[] {
        const step = this.stepAt(0, i);
        if (step?.kind === 'tie') {
            return before;
        }
        if (step?.kind !== 'played') {
            return [];
        }
        return step.notes.flatMap((n) => {
            const midi = midiOf(n);
            return midi === null ? [] : [midi];
        });
    }

    /** A bar per step of the selected lane, its height the setting. */
    params(): void {
        const { barRows, cols } = this.layout;
        const lane = this.tab.mode === 'kit' ? this.ui.lane : 0;
        const page = PARAM_PAGES[this.ui.paramPage];
        const bottom = barRows - 1;
        for (let x = 0; x < cols; x++) {
            const i = this.ui.page * cols + x;
            const raw = this.tab.voices[lane]?.[i];
            const height = raw
                ? barValueIndex(
                      this.ui.paramPage,
                      raw,
                      this.ui.lens ?? this.playing[lane]?.loop ?? 0,
                  )
                : null;
            if (height === null) {
                continue;
            }
            for (let h = 0; h <= height && h < page.values.length; h++) {
                this.set(x, bottom - h, {
                    kind: h === height ? 'barTop' : 'bar',
                });
            }
        }
    }
}

/** Whether `control` shows as on. */
function controlOn(control: GridControl, ui: GridUiState): boolean {
    switch (control) {
        case 'edit':
        case 'roll':
        case 'params':
            return ui.view === control;
        case 'shift':
            return ui.shift;
        case 'copy':
            return ui.copying;
        case 'lens1':
        case 'lens2':
        case 'lens3':
        case 'lens4':
            return ui.lens === Number(control.slice(4)) - 1;
        default:
            return false;
    }
}

function drawControls(
    layout: GridLayout,
    tab: GridTab | undefined,
    ui: GridUiState,
    set: Set,
): void {
    const layer = layout.controls[ui.shift ? layout.controls.length - 1 : 0];
    layer.forEach((control, x) => {
        if (control === null || (control === 'roll' && tab?.mode !== 'note')) {
            return;
        }
        set(x, layout.controlRow, {
            kind: controlOn(control, ui) ? 'controlOn' : 'control',
        });
    });
}

function drawTabs(
    layout: GridLayout,
    { flashing, selected, tabs, ui }: GridFrameInput,
    set: Set,
): void {
    const first = ui.shift ? layout.cols : 0;
    for (let x = 0; x < layout.cols; x++) {
        const t = first + x;
        if (t >= tabs.length) {
            break;
        }
        set(x, layout.tabRow, {
            kind:
                t === selected
                    ? 'tabSelected'
                    : flashing.tabs.has(t)
                      ? 'flash'
                      : 'tab',
        });
    }
}

/** The level a varibright grid lights `cell` at. */
/** Roll's background for an empty step on the row of `midi`, so the rows
 *  read as a keyboard on its side. */
function pitchRow(midi: number): CellKind {
    if (isBlackKey(midi)) return 'off';
    return midi % 12 === 0 ? 'cRow' : 'whiteRow';
}

export function levelOf(cell: GridCell): number {
    switch (cell.kind) {
        case 'off':
            return 0;
        case 'whiteRow':
            return 1;
        // Dim, but clear of off: the steps a lane loops over show its length.
        case 'empty':
        case 'blackKey':
        case 'cRow':
            return 2;
        case 'control':
        case 'ghost':
            return 3;
        case 'key':
        case 'tab':
        case 'playhead':
            return 4;
        case 'tail':
            return 5;
        case 'onset':
            return 6 + Math.round(cell.velocity ?? 5);
        case 'bar':
            return 6;
        case 'flash':
            return 9;
        case 'keyLit':
            return 10;
        case 'controlOn':
        case 'barTop':
            return 12;
        case 'cursor':
        case 'held':
        case 'tabSelected':
            return 15;
    }
}

/** Whether a grid with on/off lights lights `cell`; `blink` is the phase of
 *  a flash. */
export function monoOf(cell: GridCell, blink: boolean): boolean {
    switch (cell.kind) {
        case 'flash':
            return blink;
        case 'onset':
        case 'cursor':
        case 'held':
        case 'keyLit':
        case 'controlOn':
        case 'tabSelected':
        case 'bar':
        case 'barTop':
            return true;
        default:
            return false;
    }
}

/** A frame's levels, for a grid of either kind. */
export function frameLevels(
    cells: readonly GridCell[],
    varibright: boolean,
    blink: boolean,
): Uint8Array {
    return Uint8Array.from(cells, (cell) =>
        varibright ? levelOf(cell) : monoOf(cell, blink) ? 15 : 0,
    );
}
