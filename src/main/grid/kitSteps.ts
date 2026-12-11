/**
 * The steps of a kit-mode `$grid`: a voice per kit hit that has any steps,
 * in kit order, one per line, each looping at its own length. Edits keep the
 * string's layout, rest spelling and the column alignment of its voices.
 */
import { DEFAULT_KIT } from '../dsl/miniNotation/kit';
import { gridText } from './noteSteps';
import {
    joinVoices,
    writeGridText,
    type GridText,
    restOf,
    setToken,
    setVoiceLength,
    splitVoices,
    voiceText,
    type VoiceText,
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
    private readonly voices: VoiceText[];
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
            (v) => v.tokens.length > 0,
        );
        this.rest = restOf(this.frame.steps);
    }

    get text(): string {
        return this.blank && this.voices.length === 0
            ? ''
            : writeGridText(this.frame, joinVoices(this.voices));
    }

    get stepsPerCycle(): number {
        return this.frame.stepsPerCycle;
    }

    /** The steps lane `lane` loops over: 0 while it has no voice. */
    laneLength(lane: number): number {
        return this.voiceOf(lane)?.tokens.length ?? 0;
    }

    /** Each lane's steps as the grid's views draw them, null for a lane
     *  with no voice. */
    get gridVoices(): (GridStep[] | null)[] {
        return DEFAULT_KIT.map(
            (_, lane) => this.voiceOf(lane)?.tokens.map(gridStepOf) ?? null,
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
        if (i >= voice.tokens.length) {
            this.resize(lane, voice, i + 1);
        }
        const token = voice.tokens[i];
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
        const token = voice?.tokens[i];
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
        const token = voice?.tokens[i];
        if (voice && token !== undefined && isPlayed(token)) {
            this.set(voice, i, withLoops(token, count));
        }
    }

    /** Copy step `from` of lane `fromLane` onto step `to` of lane `lane`,
     *  its hits played by `lane`. */
    paste(fromLane: number, from: number, lane: number, to: number): void {
        const token = this.voiceOf(fromLane)?.tokens[from] ?? this.rest;
        const hit = token.replace(
            new RegExp(`\\b${DEFAULT_KIT[fromLane]}\\b`, 'g'),
            DEFAULT_KIT[lane],
        );
        const voice =
            this.voiceOf(lane) ?? (isPlayed(hit) ? this.addVoice(lane) : null);
        if (!voice || (to >= voice.tokens.length && !isPlayed(hit))) {
            return;
        }
        if (to >= voice.tokens.length) {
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

    private resize(lane: number, voice: VoiceText, length: number): void {
        this.tails[lane] = resizeVoice(
            voice,
            length,
            this.tails[lane] ?? [],
            this.rest,
        );
    }

    private set(voice: VoiceText, i: number, text: string): void {
        setToken(voice, i, text, this.voices.length > 1);
    }

    private voiceOf(lane: number): VoiceText | undefined {
        return this.voices.find((voice) => laneOf(voice) === lane);
    }

    /** A voice of a cycle of rests for `lane`, on a line of its own in kit order. */
    private addVoice(lane: number): VoiceText {
        const at = this.voices.findIndex((voice) => laneOf(voice) > lane);
        const index = at < 0 ? this.voices.length : at;
        const neighbour = this.voices[index - 1] ?? this.voices[index];
        const voice: VoiceText = neighbour
            ? {
                  lead: neighbour.lead,
                  seps: [...neighbour.seps],
                  tokens: [...neighbour.tokens],
                  trail: '',
              }
            : { lead: '', seps: [], tokens: [], trail: '' };
        voice.tokens.forEach((_, k) => setToken(voice, k, this.rest, true));
        setVoiceLength(voice, this.stepsPerCycle, () => this.rest);
        const lineLead =
            this.voices.find(({ lead }) => lead.includes('\n'))?.lead ?? '\n';
        if (index === 0 && neighbour) {
            neighbour.lead = lineLead;
        } else if (neighbour) {
            voice.lead = lineLead;
        }
        if (index === this.voices.length && neighbour) {
            voice.trail = neighbour.trail;
            neighbour.trail = '';
        }
        this.voices.splice(index, 0, voice);
        return voice;
    }

    /** Drop a voice that no longer plays a step. */
    private dropIfSilent(voice: VoiceText): void {
        if (voice.tokens.some(isPlayed)) {
            return;
        }
        const index = this.voices.indexOf(voice);
        const [next, previous] = [
            this.voices[index + 1],
            this.voices[index - 1],
        ];
        if (index === 0 && next) {
            next.lead = voice.lead;
        }
        if (!next && previous) {
            previous.trail = voice.trail;
        }
        this.voices.splice(index, 1);
    }
}

/** The kit lane `voice` plays: the lane of its first word. */
function laneOf(voice: VoiceText): number {
    const symbol = /[a-zA-Z][a-zA-Z0-9]*/.exec(voiceText(voice))?.[0];
    return symbol === undefined ? -1 : DEFAULT_KIT.indexOf(symbol);
}
