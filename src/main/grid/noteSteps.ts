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
import { FULL_VELOCITY, isPlayed, readStep, writeStep } from './stepToken';

export class NoteSteps {
    private readonly voice: VoiceText;
    private readonly rest: string;
    /** What each step held before it was turned off. */
    private readonly turnedOff = new Map<number, string>();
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

    /**
     * Turn step `i` off, or on with `note` (the last key pressed), else what it
     * held before, else the nearest note to its left.
     */
    toggle(i: number, note: string | null, velocity = FULL_VELOCITY): void {
        this.reach(i);
        const old = this.voice.tokens[i];
        if (isPlayed(old)) {
            this.turnedOff.set(i, old);
            this.set(i, this.rest);
            this.clearTies(i + 1);
            return;
        }
        const remembered = this.turnedOff.get(i);
        const text =
            note === null && remembered !== undefined
                ? remembered
                : writeStep({
                      chance: '',
                      notes: [note ?? this.noteLeftOf(i)],
                      ratchet: '',
                      velocity,
                  });
        this.set(i, text);
    }

    /** Play `notes` together on each of `steps`, keeping their other parts. */
    setNotes(steps: number[], notes: string[], velocity = FULL_VELOCITY): void {
        for (const i of steps) {
            this.reach(i);
            const step = readStep(this.voice.tokens[i]);
            this.set(
                i,
                writeStep(
                    step.kind === 'played'
                        ? { ...step, notes }
                        : { chance: '', notes, ratchet: '', velocity },
                ),
            );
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
