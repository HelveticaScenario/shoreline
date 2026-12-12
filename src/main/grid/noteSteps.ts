/**
 * The steps of a note-mode `$grid`, edited by grid gestures and printed back
 * into its `<steps>*N` string, laid out by `inLines` with its rest spelling
 * kept.
 */
import {
    printGridText,
    readGridText,
    type GridText,
    restOf,
    resizeVoice,
    setStepsPerCycle,
    splitVoices,
} from './stepLayout';
import type { GridStep } from '../../shared/grid/model';
import {
    FULL_VELOCITY,
    gridStepOf,
    isPlayed,
    loopEntry,
    readLoop,
    readStep,
    withLoopEntry,
    writeLoop,
    writeStep,
    type PlayedStep,
    type Step,
} from './stepToken';

export class NoteSteps {
    private readonly frame: GridText;
    /** The string was empty: it stays empty until a step or speed is
     *  written. */
    private blank: boolean;
    private readonly voice: string[];
    private readonly rest: string;
    /** What each step held before it was turned off. */
    private readonly turnedOff = new Map<string, string>();
    /** The steps a shortening dropped, which lengthening brings back. */
    tail: string[] = [];

    /** Throws for a string that isn't `<steps>*N`. */
    constructor(source: string) {
        this.frame = gridText(source);
        this.blank = source.trim() === '';
        [this.voice] = splitVoices(this.frame.steps);
        this.rest = restOf(this.frame.steps);
    }

    get text(): string {
        return this.blank && this.length === 0
            ? ''
            : printGridText(this.frame, [this.voice]);
    }

    get stepsPerCycle(): number {
        return this.frame.stepsPerCycle;
    }

    get length(): number {
        return this.voice.length;
    }

    /** Whether any step plays. */
    get plays(): boolean {
        return this.voice.some((token) => isPlayed(token));
    }

    /** Play `stepsPerCycle` steps to a cycle; an empty sequence takes a cycle
     *  of rests to write it on. */
    setStepsPerCycle(stepsPerCycle: number): void {
        setStepsPerCycle(this.frame, stepsPerCycle);
        this.blank = false;
        if (this.length === 0) {
            this.setLength(stepsPerCycle);
        }
    }

    /** The steps as the grid's views draw them. */
    get gridSteps(): GridStep[] {
        return this.voice.map(gridStepOf);
    }

    /** The steps past the length that lengthening brings back. */
    get gridGhosts(): GridStep[] {
        return this.tail.map(gridStepOf);
    }

    /**
     * Turn step `i` off, or on with `note` (the last key pressed), else what it
     * held before, else the nearest note to its left. A `<…>` step turns the
     * entry loop `loop` plays on or off.
     */
    toggle(
        i: number,
        note: string | null,
        velocity = FULL_VELOCITY,
        loop = 0,
    ): void {
        this.reach(i);
        const token = this.voice[i];
        const old = loopEntry(token, loop);
        const loops = readLoop(token);
        const key = loops ? `${i}:${loop % loops.length}` : String(i);
        if (isPlayed(old)) {
            this.turnedOff.set(key, old);
            this.set(i, withLoopEntry(token, loop, this.rest));
            if (!isPlayed(this.voice[i])) {
                this.clearTies(i + 1);
                this.clearUnheldStart();
            }
            return;
        }
        const remembered = this.turnedOff.get(key);
        const text =
            note === null && remembered !== undefined
                ? remembered
                : writeStep({
                      marks: '',
                      notes: [note ?? this.noteLeftOf(i)],
                      velocity,
                  });
        this.set(i, withLoopEntry(token, loop, text));
    }

    /** Play `notes` together on each of `steps`, keeping their other parts. */
    setNotes(
        steps: number[],
        notes: string[],
        velocity = FULL_VELOCITY,
        loop = 0,
    ): void {
        for (const i of steps) {
            if (notes.length === 0) {
                if (isPlayed(loopEntry(this.voice[i] ?? this.rest, loop))) {
                    this.toggle(i, null, velocity, loop);
                }
                continue;
            }
            this.edit(i, loop, (step) =>
                step.kind === 'played'
                    ? { ...step, notes }
                    : { marks: '', notes, velocity },
            );
        }
    }

    /** Rewrite every note the steps play, dropped steps included, with
     *  `map`, keeping velocities, marks, rests and ties. */
    mapNotes(map: (note: string) => string[]): void {
        const token = (text: string): string => {
            const loops = readLoop(text);
            if (loops) {
                return writeLoop(loops.map(token));
            }
            const step = readStep(text);
            return step.kind === 'played'
                ? writeStep({ ...step, notes: step.notes.flatMap(map) })
                : text;
        };
        this.voice.splice(0, this.voice.length, ...this.voice.map(token));
        this.tail = this.tail.map(token);
        this.turnedOff.clear();
    }

    /** Rewrite the entry loop `loop` plays of step `i` with `change`, which
     *  gives null to leave it. */
    private edit(
        i: number,
        loop: number,
        change: (step: Step) => PlayedStep | null,
    ): void {
        this.reach(i);
        const token = this.voice[i];
        const changed = change(readStep(loopEntry(token, loop)));
        if (changed) {
            this.set(i, withLoopEntry(token, loop, writeStep(changed)));
        }
    }

    /** Hold step `from` through step `to` with ties; through the last step
     *  into the first when `to` is before `from`. */
    tie(
        from: number,
        to: number,
        note: string | null = null,
        velocity = FULL_VELOCITY,
    ): void {
        if (to === from) {
            return;
        }
        if (!isPlayed(this.voice[from] ?? this.rest)) {
            this.toggle(from, note, velocity);
        }
        this.reach(Math.max(from, to));
        const wraps = to < from;
        for (let i = from + 1; i < (wraps ? this.length : to + 1); i++) {
            this.set(i, '_');
        }
        if (wraps) {
            for (let i = 0; i <= to; i++) {
                this.set(i, '_');
            }
        }
        this.clearTies(to + 1);
    }

    /** Make the sequence `length` steps long, giving back the steps it
     *  dropped last, less ties that no longer follow a note. */
    setLength(length: number): void {
        const from = this.length;
        this.tail = resizeVoice(this.voice, length, this.tail, this.rest);
        if (length > from && !isHeld(this.voice[from - 1])) {
            this.clearTies(from);
        }
        this.clearUnheldStart();
    }

    /** Extend the steps through step `i`, or to a cycle for an empty string. */
    private reach(i: number): void {
        const length = Math.max(
            i + 1,
            this.length === 0 ? this.stepsPerCycle : this.length,
        );
        if (length > this.length) {
            this.setLength(length);
        }
    }

    private set(i: number, text: string): void {
        this.voice[i] = text;
    }

    /** Turn the ties the steps start with into rests unless the last step
     *  holds a note into them. */
    private clearUnheldStart(): void {
        let k = this.length - 1;
        while (k > 0 && this.voice[k] === '_') {
            k--;
        }
        if (k === 0 || !isPlayed(this.voice[k] ?? this.rest)) {
            this.clearTies(0);
        }
    }

    /** Turn the ties from step `i` on into rests. */
    private clearTies(i: number): void {
        for (let k = i; this.voice[k] === '_'; k++) {
            this.set(k, this.rest);
        }
    }

    private noteLeftOf(i: number): string {
        for (let k = i - 1; k >= 0; k--) {
            const step = readStep(this.voice[k]);
            if (step.kind === 'played') {
                return step.notes[0];
            }
        }
        return 'c3';
    }
}

/** Whether a tie after `token` holds a note: it plays or is a tie itself. */
function isHeld(token: string | undefined): boolean {
    return token !== undefined && token !== '-' && token !== '~';
}

/** `source` read as `<steps>*N`; throws for anything else. */
export function gridText(source: string): GridText {
    const text = readGridText(source);
    if (!text) {
        throw new Error(`not a $grid string: ${source}`);
    }
    return text;
}
