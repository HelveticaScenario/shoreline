/**
 * Draws a frame of the grid: the selected tab's steps and pads and the
 * buttons, or, while the tab or scale button is held, its screen. A frame is
 * a cell kind per key, which `levelOf` lights.
 */
import {
    BUTTONS,
    GRID_COLS,
    GRID_ROWS,
    KEY_MODE_ROW,
    kitPadKey,
    MAX_STEPS,
    MAX_TABS,
    notePadKeys,
    ROOT_ROW,
    SCALE_ROW,
    stepKey,
    type GridButton,
} from './layout';
import { isOnset, stepInLoop, type GridStep, type GridTab } from './model';
import { movedPads, noteMidi, padMidi, type PadOrigin } from './pads';
import { GRID_SCALES, inScale, isRoot } from './scales';

export type CellKind =
    | 'off'
    /** A step inside the lane's length that plays nothing. */
    | 'empty'
    /** A step past the lane's length that lengthening brings back. */
    | 'ghost'
    | 'onset'
    /** A step a tie holds. */
    | 'tail'
    /** The step playing now. */
    | 'cursor'
    | 'held'
    /** A note outside the key, or a kit pad whose lane plays nothing. */
    | 'pad'
    /** A note in the key, or a kit pad whose lane plays. */
    | 'padLit'
    | 'padRoot'
    /** The notes new steps take, or the kit lane selected. */
    | 'padSelected'
    /** The notes of the step held. */
    | 'padStep'
    /** A note, or a kit lane, sounding now. */
    | 'padSounding'
    | 'button'
    | 'buttonOn'
    /** A choice on the scale screen, and the one chosen. */
    | 'option'
    | 'optionOn'
    | 'tab'
    | 'tabSelected'
    /** A tab that started a step just now. */
    | 'flash';

export interface GridCell {
    kind: CellKind;
    /** `onset`: the step's velocity, 0–5. */
    velocity?: number;
}

/** A screen shown while its button is held. */
export type GridScreen = 'tabs' | 'scale';

/** What the player has chosen on the grid, per selected tab. */
export interface GridUiState extends PadOrigin {
    /** Kit mode: the lane steps edit. */
    lane: number;
    /** Note mode: the notes new steps take, as MIDI notes. */
    notes: number[];
    /** The steps held down. */
    held: number[];
    screen: GridScreen | null;
    shift: boolean;
}

export interface GridFrameInput {
    tabs: GridTab[];
    selected: number;
    ui: GridUiState;
    /** Per tab, per lane: the step playing and its loop, or null. */
    playing: ({ step: number; loop: number } | null)[][];
    /** Tabs, and lanes of the selected tab, that started a step just now. */
    flashing: { tabs: ReadonlySet<number>; lanes: ReadonlySet<number> };
}

type Put = (x: number, y: number, cell: GridCell) => void;

export function renderFrame(input: GridFrameInput): GridCell[] {
    const cells: GridCell[] = Array.from(
        { length: GRID_COLS * GRID_ROWS },
        () => ({ kind: 'off' }),
    );
    const set: Put = (x, y, cell) => {
        cells[y * GRID_COLS + x] = cell;
    };
    const { ui } = input;
    const tab = input.tabs[input.selected];
    if (ui.screen === 'tabs') {
        drawTabs(input, set);
    } else if (ui.screen === 'scale' && tab?.mode === 'note') {
        drawScales(tab, set);
    } else if (tab) {
        const draw = new TabDraw(tab, ui, input.playing[input.selected] ?? []);
        draw.steps(set);
        if (tab.mode === 'kit') {
            draw.kitPads(input.flashing.lanes, set);
        } else {
            draw.notePads(set);
        }
    }
    drawButtons(tab, ui, input.tabs.length > 0, set);
    return cells;
}

class TabDraw {
    constructor(
        private readonly tab: GridTab,
        private readonly ui: GridUiState,
        private readonly playing: ({ step: number; loop: number } | null)[],
    ) {}

    /** The lane the steps show. */
    private get lane(): number {
        return this.tab.mode === 'kit' ? this.ui.lane : 0;
    }

    /** Step `i` of the lane shown, as the loop playing now plays it. */
    private stepAt(i: number): GridStep | undefined {
        const step = this.tab.voices[this.lane]?.[i];
        return step && stepInLoop(step, this.playing[this.lane]?.loop ?? 0);
    }

    steps(set: Put): void {
        const voice = this.tab.voices[this.lane] ?? [];
        const length =
            voice.length === 0 ? this.tab.stepsPerCycle : voice.length;
        const cursor = this.playing[this.lane]?.step;
        for (let i = 0; i < MAX_STEPS; i++) {
            const [x, y] = stepKey(i);
            set(
                x,
                y,
                this.ui.held.includes(i)
                    ? { kind: 'held' }
                    : i === cursor
                      ? { kind: 'cursor' }
                      : i >= length
                        ? this.ghostAt(i - voice.length)
                        : stepCell(this.stepAt(i)),
            );
        }
    }

    private ghostAt(i: number): GridCell {
        const ghost = this.tab.ghosts[this.lane]?.[i];
        return ghost && ghost.kind !== 'rest'
            ? { kind: 'ghost' }
            : { kind: 'off' };
    }

    /** The MIDI notes step `i` plays, following a tie back to its note. */
    private notesOf(i: number | undefined): Set<number> {
        let step = i === undefined ? undefined : this.stepAt(i);
        for (let k = i ?? 0; step?.kind === 'tie' && k > 0;) {
            step = this.stepAt(--k);
        }
        const notes = step?.kind === 'played' ? step.notes : [];
        return new Set(notes.flatMap((note) => noteMidi(this.tab, note) ?? []));
    }

    notePads(set: Put): void {
        const { key } = this.tab;
        const sounding = this.notesOf(this.playing[0]?.step);
        const held = this.ui.held.length > 0;
        const marked = held
            ? this.notesOf(this.ui.held[0])
            : new Set(this.ui.notes);
        for (const { col, row, x, y } of notePadKeys()) {
            const midi = padMidi(this.tab, this.ui, col, row);
            if (midi === null) {
                continue;
            }
            set(x, y, {
                kind: sounding.has(midi)
                    ? 'padSounding'
                    : marked.has(midi)
                      ? held
                          ? 'padStep'
                          : 'padSelected'
                      : isRoot(key, midi)
                        ? 'padRoot'
                        : inScale(key, midi)
                          ? 'padLit'
                          : 'pad',
            });
        }
    }

    kitPads(flashing: ReadonlySet<number>, set: Put): void {
        this.tab.voices.forEach((voice, lane) => {
            const [x, y] = kitPadKey(lane);
            set(x, y, {
                kind: flashing.has(lane)
                    ? 'padSounding'
                    : lane === this.ui.lane
                      ? 'padSelected'
                      : voice?.some(isOnset)
                        ? 'padLit'
                        : 'pad',
            });
        });
    }
}

function stepCell(step: GridStep | undefined): GridCell {
    if (!step || step.kind === 'rest') {
        return { kind: 'empty' };
    }
    if (step.kind === 'tie') {
        return { kind: 'tail' };
    }
    return {
        kind: 'onset',
        velocity: step.kind === 'played' ? step.velocity : 5,
    };
}

/** The scale screen: the roots, In key and Chromatic, and the scales. */
function drawScales({ inKey, key }: GridTab, set: Put): void {
    const option = (on: boolean): GridCell => ({
        kind: on ? 'optionOn' : 'option',
    });
    for (let root = 0; root < 12; root++) {
        set(root, ROOT_ROW, option(root === key.root));
    }
    set(0, KEY_MODE_ROW, option(inKey));
    set(1, KEY_MODE_ROW, option(!inKey));
    GRID_SCALES.forEach((scale, i) => {
        set(
            i % GRID_COLS,
            SCALE_ROW + Math.floor(i / GRID_COLS),
            option(sameScale(scale, key.scale)),
        );
    });
}

/** Whether scale names `a` and `b` are the same, as the engine reads them. */
function sameScale(a: string, b: string): boolean {
    const words = (name: string) => name.trim().toLowerCase().split(/\s+/);
    return words(a).join(' ') === words(b).join(' ');
}

function drawTabs(
    { flashing, selected, tabs }: GridFrameInput,
    set: Put,
): void {
    for (let t = 0; t < Math.min(tabs.length, MAX_TABS); t++) {
        set(t % GRID_COLS, Math.floor(t / GRID_COLS), {
            kind:
                t === selected
                    ? 'tabSelected'
                    : flashing.tabs.has(t)
                      ? 'flash'
                      : 'tab',
        });
    }
}

function drawButtons(
    tab: GridTab | undefined,
    ui: GridUiState,
    hasTabs: boolean,
    set: Put,
): void {
    const draw = (button: GridButton, on: boolean) => {
        const [x, y] = BUTTONS[button];
        set(x, y, { kind: on ? 'buttonOn' : 'button' });
    };
    if (hasTabs) {
        draw('tabs', ui.screen === 'tabs');
    }
    if (ui.screen === 'tabs' || !tab) {
        return;
    }
    draw('shift', ui.shift);
    if (tab.mode !== 'note') {
        return;
    }
    draw('scale', ui.screen === 'scale');
    if (ui.screen === null) {
        for (const [button, by] of [
            ['octaveUp', 1],
            ['octaveDown', -1],
        ] as const) {
            if (movedPads(tab, ui, by, ui.shift)) {
                draw(button, false);
            }
        }
    }
}

/** The level the grid lights `cell` at. */
export function levelOf(cell: GridCell): number {
    switch (cell.kind) {
        case 'off':
            return 0;
        case 'pad':
            return 1;
        // Dim, but clear of off: the steps a lane loops over show its length.
        case 'empty':
            return 2;
        case 'ghost':
            return 3;
        case 'padLit':
        case 'button':
        case 'option':
        case 'tab':
            return 4;
        case 'tail':
            return 5;
        case 'onset':
            return 6 + Math.round(cell.velocity ?? 5);
        case 'padRoot':
            return 7;
        case 'flash':
            return 9;
        case 'padSelected':
        case 'padStep':
            return 11;
        case 'buttonOn':
            return 12;
        case 'cursor':
        case 'held':
        case 'optionOn':
        case 'padSounding':
        case 'tabSelected':
            return 15;
    }
}

/** A frame's levels. */
export function frameLevels(cells: readonly GridCell[]): Uint8Array {
    return Uint8Array.from(cells, levelOf);
}
