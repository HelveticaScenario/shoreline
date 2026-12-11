/**
 * The steps of a note-mode `$grid`, edited by grid gestures and printed back
 * into its `<steps>*N` string with the string's layout and rest spelling kept.
 */
import {
    joinVoices,
    readGridText,
    writeGridText,
    type GridText,
    restOf,
    setToken,
    resizeVoice,
    splitVoices,
    type VoiceText,
} from './stepLayout';
import type { StepParam } from '../../shared/grid/gestures';
import type { GridStep } from '../../shared/grid/model';
import {
    FULL_VELOCITY,
    gridStepOf,
    isPlayed,
    loopEntry,
    readLoop,
    readStep,
    withLoopEntry,
    withLoops,
    withParam,
    writeStep,
    type PlayedStep,
    type Step,
} from './stepToken';

export class NoteSteps {
    private readonly frame: GridText;
    /** The string was empty: it stays empty until a step is written. */
    private readonly blank: boolean;
    private readonly voice: VoiceText;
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
            : writeGridText(this.frame, joinVoices([this.voice]));
    }

    get stepsPerCycle(): number {
        return this.frame.stepsPerCycle;
    }

    get length(): number {
        return this.voice.tokens.length;
    }

    /** The steps as the grid's views draw them. */
    get gridSteps(): GridStep[] {
        return this.voice.tokens.map(gridStepOf);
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
        const token = this.voice.tokens[i];
        const old = loopEntry(token, loop);
        const loops = readLoop(token);
        const key = loops ? `${i}:${loop % loops.length}` : String(i);
        if (isPlayed(old)) {
            this.turnedOff.set(key, old);
            this.set(i, withLoopEntry(token, loop, this.rest));
            if (!isPlayed(this.voice.tokens[i])) {
                this.clearTies(i + 1);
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
                if (
                    isPlayed(loopEntry(this.voice.tokens[i] ?? this.rest, loop))
                ) {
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

    /** Set a played step's velocity, ratchet or chance. */
    setParam(
        i: number,
        param: StepParam,
        value: number | null,
        loop = 0,
    ): void {
        if (i < this.length) {
            this.edit(i, loop, (step) =>
                step.kind === 'played' ? withParam(step, param, value) : null,
            );
        }
    }

    /** Make step `i` play `count` steps in turn, one per loop. */
    setLoops(i: number, count: number): void {
        const token = this.voice.tokens[i];
        if (token !== undefined && token !== '_' && isPlayed(token)) {
            this.set(i, withLoops(token, count));
        }
    }

    /** Rewrite the entry loop `loop` plays of step `i` with `change`, which
     *  gives null to leave it. */
    private edit(
        i: number,
        loop: number,
        change: (step: Step) => PlayedStep | null,
    ): void {
        this.reach(i);
        const token = this.voice.tokens[i];
        const changed = change(readStep(loopEntry(token, loop)));
        if (changed) {
            this.set(i, withLoopEntry(token, loop, writeStep(changed)));
        }
    }

    /** Hold step `from` through step `to` with ties. */
    tie(
        from: number,
        to: number,
        note: string | null = null,
        velocity = FULL_VELOCITY,
    ): void {
        if (to <= from) {
            return;
        }
        if (!isPlayed(this.voice.tokens[from] ?? this.rest)) {
            this.toggle(from, note, velocity);
        }
        this.reach(to);
        for (let i = from + 1; i <= to; i++) {
            this.set(i, '_');
        }
        this.clearTies(to + 1);
    }

    /** Make the sequence `length` steps long, giving back the steps it
     *  dropped last, less ties that no longer follow a note. */
    setLength(length: number): void {
        const from = this.length;
        this.tail = resizeVoice(this.voice, length, this.tail, this.rest);
        if (length > from && !isHeld(this.voice.tokens[from - 1])) {
            this.clearTies(from);
        }
    }

    /** Copy step `from` onto step `to`, as written. */
    paste(from: number, to: number): void {
        this.pastePage(from, to, 1);
    }

    /** Copy `count` steps from step `from` on onto those from step `to` on.
     *  Steps past the end copy as rests, and lengthen the sequence only to
     *  hold the steps that play. */
    pastePage(from: number, to: number, count: number): void {
        const tokens = Array.from(
            { length: count },
            (_, k) => this.voice.tokens[from + k] ?? this.rest,
        );
        const last = tokens.findLastIndex((t) => t !== this.rest);
        if (last < 0 && to >= this.length) {
            return;
        }
        this.reach(Math.max(to + last, to));
        tokens.forEach((token, k) => {
            if (to + k < this.length) this.set(to + k, token);
        });
        const end = Math.min(to + count, this.length);
        if (!isHeld(this.voice.tokens[end - 1])) {
            this.clearTies(end);
        }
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
        setToken(this.voice, i, text, false);
    }

    /** Turn the ties from step `i` on into rests. */
    private clearTies(i: number): void {
        for (let k = i; this.voice.tokens[k] === '_'; k++) {
            this.set(k, this.rest);
        }
    }

    private noteLeftOf(i: number): string {
        for (let k = i - 1; k >= 0; k--) {
            const step = readStep(this.voice.tokens[k]);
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
