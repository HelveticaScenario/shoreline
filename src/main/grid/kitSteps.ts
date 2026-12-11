/**
 * The steps of a kit-mode `$grid`: a voice per kit hit that has any steps,
 * in kit order, each looping at its own length, printed back laid out by
 * `inLines` with the string's rest spelling kept.
 */
import { DEFAULT_KIT } from '../dsl/miniNotation/kit';
import { gridText } from './noteSteps';
import {
    printGridText,
    type GridText,
    restOf,
    splitVoices,
    resizeVoice,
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
} from './stepToken';

export class KitSteps {
    private readonly frame: GridText;
    private readonly blank: boolean;
    private readonly voices: string[][];
    private readonly rest: string;
    /** What each step held before it was turned off, by `lane:step`. */
    private readonly turnedOff = new Map<string, string>();
    /** Each lane's steps a shortening dropped, which lengthening brings
     *  back. */
    tails: string[][] = DEFAULT_KIT.map(() => []);

    /** Throws for a string that isn't `<steps>*N`. */
    constructor(source: string) {
        this.frame = gridText(source);
        this.blank = source.trim() === '';
        this.voices = splitVoices(this.frame.steps).filter(
            (tokens) => tokens.length > 0,
        );
        this.rest = restOf(this.frame.steps);
    }

    get text(): string {
        return this.blank && this.voices.length === 0
            ? ''
            : printGridText(this.frame, this.voices);
    }

    get stepsPerCycle(): number {
        return this.frame.stepsPerCycle;
    }

    /** The steps lane `lane` loops over: 0 while it has no voice. */
    laneLength(lane: number): number {
        return this.voiceOf(lane)?.length ?? 0;
    }

    /** Each lane's steps as the grid's views draw them, null for a lane
     *  with no voice. */
    get gridVoices(): (GridStep[] | null)[] {
        return DEFAULT_KIT.map(
            (_, lane) => this.voiceOf(lane)?.map(gridStepOf) ?? null,
        );
    }

    /** Each lane's steps past its length that lengthening brings back. */
    get gridGhosts(): GridStep[][] {
        return this.tails.map((tail) => tail.map(gridStepOf));
    }

    /** Turn step `i` of lane `lane` on or off; a `<…>` step turns the entry
     *  loop `loop` plays. */
    toggle(lane: number, i: number, velocity = FULL_VELOCITY, loop = 0): void {
        const voice = this.voiceOf(lane) ?? this.addVoice(lane);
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
            this.dropIfSilent(voice);
            return;
        }
        const hit =
            this.turnedOff.get(key) ??
            writeStep({ marks: '', notes: [DEFAULT_KIT[lane]], velocity });
        this.set(voice, i, withLoopEntry(token, loop, hit));
    }

    /** Set a hit's velocity, ratchet or chance. */
    setParam(
        lane: number,
        i: number,
        param: StepParam,
        value: number | null,
        loop = 0,
    ): void {
        const voice = this.voiceOf(lane);
        const token = voice?.[i];
        if (!voice || token === undefined) {
            return;
        }
        const step = readStep(loopEntry(token, loop));
        if (step.kind === 'played') {
            const hit = writeStep(withParam(step, param, value));
            this.set(voice, i, withLoopEntry(token, loop, hit));
        }
    }

    /** Make step `i` of lane `lane` play `count` steps in turn, one per loop. */
    setLoops(lane: number, i: number, count: number): void {
        const voice = this.voiceOf(lane);
        const token = voice?.[i];
        if (voice && token !== undefined && isPlayed(token)) {
            this.set(voice, i, withLoops(token, count));
        }
    }

    /** Copy step `from` of lane `fromLane` onto step `to` of lane `lane`,
     *  its hits played by `lane`. */
    paste(fromLane: number, from: number, lane: number, to: number): void {
        const token = this.voiceOf(fromLane)?.[from] ?? this.rest;
        const hit = token.replace(
            new RegExp(`\\b${DEFAULT_KIT[fromLane]}\\b`, 'g'),
            DEFAULT_KIT[lane],
        );
        const voice =
            this.voiceOf(lane) ?? (isPlayed(hit) ? this.addVoice(lane) : null);
        if (!voice || (to >= voice.length && !isPlayed(hit))) {
            return;
        }
        if (to >= voice.length) {
            this.resize(lane, voice, to + 1);
        }
        this.set(voice, to, hit);
        this.dropIfSilent(voice);
    }

    /** Copy `count` steps of every lane from step `from` on onto those from
     *  step `to` on. A lane shorter than the steps copied keeps looping. */
    pastePage(from: number, to: number, count: number): void {
        for (const lane of this.voices.map(laneOf)) {
            if (this.laneLength(lane) < from + count) {
                continue;
            }
            for (let k = 0; k < count; k++) {
                this.paste(lane, from + k, lane, to + k);
            }
        }
    }

    /** Make lane `lane` loop over `length` steps. */
    setLaneLength(lane: number, length: number): void {
        const voice = this.voiceOf(lane);
        if (voice) {
            this.resize(lane, voice, length);
            this.dropIfSilent(voice);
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

    private voiceOf(lane: number): string[] | undefined {
        return this.voices.find((voice) => laneOf(voice) === lane);
    }

    /** A voice of a cycle of rests for `lane`, in kit order. */
    private addVoice(lane: number): string[] {
        const at = this.voices.findIndex((voice) => laneOf(voice) > lane);
        const voice = Array<string>(this.stepsPerCycle).fill(this.rest);
        this.voices.splice(at < 0 ? this.voices.length : at, 0, voice);
        return voice;
    }

    /** Drop a voice that no longer plays a step. */
    private dropIfSilent(voice: string[]): void {
        if (!voice.some(isPlayed)) {
            this.voices.splice(this.voices.indexOf(voice), 1);
        }
    }
}

/** The kit lane `voice` plays: the lane of its first word. */
function laneOf(voice: string[]): number {
    const symbol = /[a-zA-Z][a-zA-Z0-9]*/.exec(voice.join(' '))?.[0];
    return symbol === undefined ? -1 : DEFAULT_KIT.indexOf(symbol);
}
