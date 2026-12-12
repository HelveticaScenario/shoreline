/**
 * Turns presses on a grid into gestures on the selected `$grid`, and keeps
 * what the player has chosen on the grid (the pads' octave, the notes or kit
 * lane new steps take…) per tab. Pressing a pad plays nothing: the `$grid`
 * sounds as its steps play.
 *
 * Kit mode: a pad picks the lane the steps edit, and a step press turns its
 * hit on or off; holding a pad and pressing a step sets that lane's length.
 *
 * Note mode: pads pressed together pick the notes new steps take. A step
 * toggles on a tap, writing those notes; held, it shows its notes on the pads,
 * where a press adds or takes one, and a later step pressed meanwhile ties it
 * through. Shift and a step sets the sequence's length.
 */
import type { GridGesture } from './gestures';
import {
    buttonAt,
    KEY_MODE_ROW,
    kitPadAt,
    notePadAt,
    ROOT_ROW,
    SCALE_ROW,
    stepAt,
    tabAt,
    GRID_COLS,
    type GridButton,
} from './layout';
import { stepInLoop, type GridTab } from './model';
import { movedPads, noteMidi, noteText, padMidi } from './pads';
import type { GridScreen, GridUiState } from './render';
import { GRID_SCALES } from './scales';

export interface GridInputHost {
    tabs(): GridTab[];
    selected(): number;
    select(index: number): void;
    gesture(gesture: GridGesture): void;
    /** The loop lane `lane` of the selected tab plays now. */
    playingLoop(lane: number): number | null;
}

/** C3, the chromatic pads' bottom left note until they are moved. */
const DEFAULT_LOW = 48;

/** What the player has chosen on a tab not yet played. */
export function defaultUi(tab: GridTab | undefined): GridUiState {
    return {
        held: [],
        lane: 0,
        low: DEFAULT_LOW,
        // An octave below the key's root, as the chromatic pads start.
        lowDegree: -(tab?.key.intervals.length ?? 7),
        notes: [],
        screen: null,
        shift: false,
    };
}

interface Down {
    /** Another key was pressed while this one was held. */
    used: boolean;
    /** When it went down, in ms. */
    at: number;
}

/** The longest press that is a tap, in ms. */
export const TAP_MS = 300;

export class GridInput {
    private readonly uis = new Map<string, GridUiState>();
    private readonly down = new Map<string, Down>();
    private shift = false;
    private screen: GridScreen | null = null;
    /** Kit mode: the lanes whose pads are held, in the order pressed. */
    private heldLanes: number[] = [];
    /** Note mode: the notes whose pads are held. */
    private readonly heldNotes = new Set<number>();

    constructor(
        private readonly host: GridInputHost,
        private readonly now: () => number = Date.now,
    ) {}

    /** Forget the keys held, as when another grid takes over. */
    reset(): void {
        this.down.clear();
        this.shift = false;
        this.screen = null;
        this.letGo();
    }

    /** What the player has chosen for the selected tab. */
    ui(): GridUiState {
        const tab = this.tab();
        const id = tab?.id ?? '';
        let ui = this.uis.get(id);
        if (!ui) {
            ui = defaultUi(tab);
            this.uis.set(id, ui);
        }
        ui.shift = this.shift;
        ui.screen = this.screen;
        return ui;
    }

    key(x: number, y: number, isDown: boolean): void {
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
        const button = buttonAt(x, y);
        if (button) {
            this.pressButton(button, isDown);
            return;
        }
        if (this.screen !== null) {
            if (isDown) this.pressScreen(x, y);
            return;
        }
        const tab = this.tab();
        if (!tab) {
            return;
        }
        const step = stepAt(x, y);
        if (tab.mode === 'kit') {
            if (step !== null) {
                if (isDown) this.pressKitStep(step);
            } else {
                this.pressKitPad(x, y, isDown);
            }
        } else if (step !== null) {
            this.pressNoteStep(tab, step, isDown, held);
        } else {
            this.pressNotePad(tab, x, y, isDown);
        }
    }

    private tab(): GridTab | undefined {
        return this.host.tabs()[this.host.selected()];
    }

    /** Let go of the steps and pads held, as when the view changes. */
    private letGo(): void {
        for (const ui of this.uis.values()) {
            ui.held = [];
        }
        this.heldLanes = [];
        this.heldNotes.clear();
    }

    private pressButton(button: GridButton, isDown: boolean): void {
        switch (button) {
            case 'shift':
                this.shift = isDown;
                return;
            case 'tabs':
            case 'scale':
                if (
                    isDown &&
                    (button === 'tabs' || this.tab()?.mode === 'note')
                ) {
                    this.letGo();
                    this.screen = button;
                } else if (!isDown && this.screen === button) {
                    this.screen = null;
                }
                return;
            case 'octaveUp':
            case 'octaveDown': {
                const tab = this.tab();
                if (!isDown || tab?.mode !== 'note' || this.screen !== null) {
                    return;
                }
                const ui = this.ui();
                const by = button === 'octaveUp' ? 1 : -1;
                const moved = movedPads(tab, ui, by, this.shift);
                if (moved) {
                    ui.low = moved.low;
                    ui.lowDegree = moved.lowDegree;
                }
            }
        }
    }

    /** A press on the tab or scale screen. */
    private pressScreen(x: number, y: number): void {
        if (this.screen === 'tabs') {
            const index = tabAt(x, y);
            if (index !== null && index < this.host.tabs().length) {
                this.host.select(index);
            }
            return;
        }
        if (y === ROOT_ROW && x < 12) {
            this.host.gesture({ root: x, type: 'key' });
        } else if (y === KEY_MODE_ROW && x < 2) {
            this.host.gesture({ inKey: x === 0, type: 'key' });
        } else if (y >= SCALE_ROW) {
            const scale = GRID_SCALES[(y - SCALE_ROW) * GRID_COLS + x];
            if (scale) this.host.gesture({ scale, type: 'key' });
        }
    }

    private pressKitPad(x: number, y: number, isDown: boolean): void {
        const lane = kitPadAt(x, y);
        if (lane === null || lane >= (this.tab()?.voices.length ?? 0)) {
            return;
        }
        this.heldLanes = this.heldLanes.filter((l) => l !== lane);
        if (isDown) {
            this.ui().lane = lane;
            this.heldLanes.push(lane);
        }
    }

    private pressKitStep(step: number): void {
        const held = this.heldLanes.at(-1);
        const ui = this.ui();
        if (held !== undefined || this.shift) {
            this.host.gesture({
                lane: held ?? ui.lane,
                length: step + 1,
                type: 'length',
            });
            return;
        }
        this.host.gesture({
            lane: ui.lane,
            loop: this.host.playingLoop(ui.lane) ?? 0,
            step,
            type: 'toggle',
        });
    }

    private pressNoteStep(
        tab: GridTab,
        step: number,
        isDown: boolean,
        held: Down | undefined,
    ): void {
        const ui = this.ui();
        if (isDown) {
            if (this.shift) {
                this.host.gesture({ length: step + 1, type: 'length' });
            } else if (ui.held.length > 0) {
                if (step > ui.held[0]) {
                    this.host.gesture({
                        from: ui.held[0],
                        to: step,
                        type: 'tie',
                    });
                }
            } else {
                ui.held = [step];
            }
            return;
        }
        if (!ui.held.includes(step)) {
            return;
        }
        ui.held = ui.held.filter((s) => s !== step);
        if (!held || held.used || this.now() - held.at > TAP_MS) {
            return;
        }
        const loop = this.host.playingLoop(0) ?? 0;
        const playing = this.stepNotes(tab, step, loop);
        if (playing !== null || ui.notes.length === 0) {
            this.host.gesture({ loop, step, type: 'toggle' });
        } else {
            this.host.gesture({
                loop,
                notes: this.texts(tab, ui.notes),
                steps: [step],
                type: 'notes',
            });
        }
    }

    private pressNotePad(
        tab: GridTab,
        x: number,
        y: number,
        isDown: boolean,
    ): void {
        const pad = notePadAt(x, y);
        const ui = this.ui();
        const midi = pad && padMidi(tab, ui, pad.col, pad.row);
        if (midi === null || midi === undefined) {
            return;
        }
        if (!isDown) {
            this.heldNotes.delete(midi);
            return;
        }
        const lanes = Math.max(1, tab.lanes);
        if (ui.held.length > 0) {
            const loop = this.host.playingLoop(0) ?? 0;
            const notes = this.stepNotes(tab, ui.held[0], loop) ?? [];
            const next = notes.includes(midi)
                ? notes.filter((n) => n !== midi)
                : [...notes, midi].slice(-lanes);
            this.host.gesture({
                loop,
                notes: this.texts(tab, next),
                steps: ui.held,
                type: 'notes',
            });
            return;
        }
        ui.notes =
            this.heldNotes.size > 0
                ? [...ui.notes.filter((n) => n !== midi), midi].slice(-lanes)
                : [midi];
        this.heldNotes.add(midi);
    }

    /** The MIDI notes step `step` plays on loop `loop`, or null for a step
     *  that plays nothing. */
    private stepNotes(
        tab: GridTab,
        step: number,
        loop: number,
    ): number[] | null {
        const raw = tab.voices[0]?.[step];
        const played = raw && stepInLoop(raw, loop);
        if (played?.kind === 'other') {
            return [];
        }
        return played?.kind === 'played'
            ? played.notes.flatMap((note) => noteMidi(tab, note) ?? [])
            : null;
    }

    /** MIDI notes as the tab's steps write them, lowest first. */
    private texts(tab: GridTab, notes: number[]): string[] {
        return [...notes]
            .sort((a, b) => a - b)
            .map((midi) => noteText(tab, midi));
    }
}
