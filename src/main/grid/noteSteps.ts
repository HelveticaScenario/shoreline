/**
 * The steps of a note-mode `$grid`, edited by grid gestures and printed back
 * into its steps string with the string's layout and rest spelling kept.
 */
import {
    joinVoices,
    restOf,
    setToken,
    setVoiceLength,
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
    private readonly voice: VoiceText;
    private readonly rest: string;
    /** What each step held before it was turned off. */
    private readonly turnedOff = new Map<string, string>();
    /** The steps a shortening dropped, which lengthening brings back. */
    private droppedTail: string[] = [];

    constructor(
        source: string,
        private readonly stepsPerCycle: number,
    ) {
        [this.voice] = splitVoices(source);
        this.rest = restOf(source);
    }

    get text(): string {
        return joinVoices([this.voice]);
    }

    get length(): number {
        return this.voice.tokens.length;
    }

    /** The steps as the grid's views draw them. */
    get gridSteps(): GridStep[] {
        return this.voice.tokens.map(gridStepOf);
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
    tie(from: number, to: number): void {
        if (to <= from || !isPlayed(this.voice.tokens[from] ?? this.rest)) {
            return;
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
        const tail = this.droppedTail;
        const dropped = setVoiceLength(
            this.voice,
            length,
            (k) => tail[k - from] ?? this.rest,
        );
        this.droppedTail =
            length < from ? [...dropped, ...tail] : tail.slice(length - from);
        if (length > from && !isHeld(this.voice.tokens[from - 1])) {
            this.clearTies(from);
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
