/**
 * The steps of a kit-mode `$grid`: a voice per kit hit that has any steps,
 * in kit order, each looping at its own length and playing at its own
 * steps per cycle, printed back a `<steps>*N` per speed, laid out by
 * `inLines` with the string's rest spelling kept.
 */
import { DEFAULT_KIT } from '../dsl/miniNotation/kit';
import {
    printGridGroups,
    readGridGroups,
    restOf,
    splitVoices,
    resizeVoice,
} from './stepLayout';
import type { GridStep } from '../../shared/grid/model';
import {
    FULL_VELOCITY,
    gridStepOf,
    isPlayed,
    loopEntry,
    readLoop,
    withLoopEntry,
    writeStep,
} from './stepToken';

/** A lane's steps and how many play to a cycle. */
interface Voice {
    tokens: string[];
    stepsPerCycle: number;
}

export class KitSteps {
    /** The speed a lane plays at until it is given its own: the speed most
     *  voices play at. */
    private speed: number;
    private readonly blank: boolean;
    private readonly voices: Voice[];
    private readonly rest: string;
    /** What each step held before it was turned off, by `lane:step`. */
    private readonly turnedOff = new Map<string, string>();
    /** Each lane's steps a shortening dropped, which lengthening brings
     *  back. */
    tails: string[][] = DEFAULT_KIT.map(() => []);
    /** The length each lane with no voice loops over, which its first hit
     *  takes; a steps string has no way to write a lane that plays nothing.
     *  Unset, a cycle. */
    private readonly emptyLengths = new Map<number, number>();
    /** The speed of each lane with no voice that was given one. */
    private readonly emptySpeeds = new Map<number, number>();

    /** Throws for a string that isn't `<steps>*N` parts between commas. */
    constructor(source: string) {
        const groups = readGridGroups(source);
        if (!groups) {
            throw new Error(`not a kit $grid string: ${source}`);
        }
        this.blank = source.trim() === '';
        this.voices = groups.flatMap(({ text }) =>
            splitVoices(text.steps)
                .filter((tokens) => tokens.length > 0)
                .map((tokens) => ({
                    stepsPerCycle: text.stepsPerCycle,
                    tokens,
                })),
        );
        this.voices.sort((a, b) => laneOf(a.tokens) - laneOf(b.tokens));
        this.speed = mostCommon(
            this.voices.length > 0
                ? this.voices.map((voice) => voice.stepsPerCycle)
                : [groups[0].text.stepsPerCycle],
        );
        this.rest = restOf(groups.map(({ text }) => text.steps).join(' '));
    }

    get text(): string {
        if (this.voices.length === 0) {
            return this.blank ? '' : `<>*${this.speed}`;
        }
        const speeds = [
            ...new Set(this.voices.map((voice) => voice.stepsPerCycle)),
        ];
        return printGridGroups(
            speeds.map((stepsPerCycle) => ({
                stepsPerCycle,
                voices: this.voices
                    .filter((voice) => voice.stepsPerCycle === stepsPerCycle)
                    .map((voice) => voice.tokens),
            })),
        );
    }

    /** The speed a lane plays at until it is given its own. */
    get stepsPerCycle(): number {
        return this.speed;
    }

    /** Each lane's steps per cycle. */
    get laneSpeeds(): number[] {
        return DEFAULT_KIT.map(
            (_, lane) =>
                this.voiceOf(lane)?.stepsPerCycle ??
                this.emptySpeeds.get(lane) ??
                this.speed,
        );
    }

    /** Play `stepsPerCycle` steps to a cycle on lane `lane`, or on every
     *  lane. A lane with no voice plays the speed once it has a hit. */
    setStepsPerCycle(stepsPerCycle: number, lane?: number): void {
        if (lane === undefined) {
            this.speed = stepsPerCycle;
            this.emptySpeeds.clear();
            for (const voice of this.voices) {
                voice.stepsPerCycle = stepsPerCycle;
            }
            return;
        }
        const voice = this.voiceOf(lane);
        if (voice) {
            voice.stepsPerCycle = stepsPerCycle;
        } else {
            this.emptySpeeds.set(lane, stepsPerCycle);
        }
    }

    /** Each lane's steps as the grid's views draw them, null for a lane
     *  with no voice. */
    get gridVoices(): (GridStep[] | null)[] {
        return DEFAULT_KIT.map((_, lane) => {
            const voice = this.voiceOf(lane);
            if (voice) return voice.tokens.map(gridStepOf);
            const length = this.emptyLengths.get(lane);
            return length === undefined
                ? null
                : Array.from({ length }, () => ({ kind: 'rest' }) as const);
        });
    }

    /** Each lane's steps past its length that lengthening brings back. */
    get gridGhosts(): GridStep[][] {
        return this.tails.map((tail) => tail.map(gridStepOf));
    }

    /** Turn step `i` of lane `lane` on or off; a `<…>` step turns the entry
     *  loop `loop` plays. */
    toggle(lane: number, i: number, velocity = FULL_VELOCITY, loop = 0): void {
        const lanesVoice = this.voiceOf(lane) ?? this.addVoice(lane);
        const voice = lanesVoice.tokens;
        if (i >= voice.length) {
            this.resize(lane, voice, i + 1);
        }
        const token = voice[i];
        const old = loopEntry(token, loop);
        const loops = readLoop(token);
        const key = loops
            ? `${lane}:${i}:${loop % loops.length}`
            : `${lane}:${i}`;
        if (isPlayed(old)) {
            this.turnedOff.set(key, old);
            this.set(voice, i, withLoopEntry(token, loop, this.rest));
            this.dropIfSilent(lane, lanesVoice);
            return;
        }
        const hit =
            this.turnedOff.get(key) ??
            writeStep({ marks: '', notes: [DEFAULT_KIT[lane]], velocity });
        this.set(voice, i, withLoopEntry(token, loop, hit));
    }

    /** Make lane `lane` loop over `length` steps. */
    setLaneLength(lane: number, length: number): void {
        const voice = this.voiceOf(lane);
        if (voice) {
            this.resize(lane, voice.tokens, length);
            this.dropIfSilent(lane, voice);
        } else {
            this.emptyLengths.set(lane, length);
        }
    }

    private resize(lane: number, voice: string[], length: number): void {
        this.tails[lane] = resizeVoice(
            voice,
            length,
            this.tails[lane] ?? [],
            this.rest,
        );
    }

    private set(voice: string[], i: number, text: string): void {
        voice[i] = text;
    }

    private voiceOf(lane: number): Voice | undefined {
        return this.voices.find((voice) => laneOf(voice.tokens) === lane);
    }

    /** A voice of rests for `lane` at its length and speed, in kit order. */
    private addVoice(lane: number): Voice {
        const at = this.voices.findIndex(
            (voice) => laneOf(voice.tokens) > lane,
        );
        const stepsPerCycle = this.emptySpeeds.get(lane) ?? this.speed;
        const length = this.emptyLengths.get(lane) ?? stepsPerCycle;
        this.emptyLengths.delete(lane);
        this.emptySpeeds.delete(lane);
        const voice = {
            stepsPerCycle,
            tokens: Array<string>(length).fill(this.rest),
        };
        this.voices.splice(at < 0 ? this.voices.length : at, 0, voice);
        return voice;
    }

    /** Drop lane `lane`'s `voice` if it no longer plays a step, keeping its
     *  length and speed. */
    private dropIfSilent(lane: number, voice: Voice): void {
        if (!voice.tokens.some(isPlayed)) {
            this.voices.splice(this.voices.indexOf(voice), 1);
            this.emptyLengths.set(lane, voice.tokens.length);
            if (voice.stepsPerCycle !== this.speed) {
                this.emptySpeeds.set(lane, voice.stepsPerCycle);
            }
        }
    }
}

/** The value `values` hold most, the first of those tied. */
function mostCommon(values: number[]): number {
    const counts = new Map<number, number>();
    for (const value of values) {
        counts.set(value, (counts.get(value) ?? 0) + 1);
    }
    let best = values[0];
    for (const [value, count] of counts) {
        if (count > (counts.get(best) ?? 0)) best = value;
    }
    return best;
}

/** The kit lane `voice` plays: the lane of its first word. */
function laneOf(voice: string[]): number {
    const symbol = /[a-zA-Z][a-zA-Z0-9]*/.exec(voice.join(' '))?.[0];
    return symbol === undefined ? -1 : DEFAULT_KIT.indexOf(symbol);
}
